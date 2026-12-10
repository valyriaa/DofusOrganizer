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
    const MAX_BUY_RUNES_PER_RUN = 100;
    const MAX_BUY_RUNES_BATCH_PER_TEMPLATE = 1500;
    const MAX_FM_RUN_BUDGET_KAMAS = 1000000;
    const DEFAULT_MAX_ITEM_UP_BUDGET_KAMAS = 120000;
    const DEFAULT_ITEM_UP_BUDGET_KAMAS_BY_TEMPLATE_ID = Object.freeze({ 8856: DEFAULT_MAX_ITEM_UP_BUDGET_KAMAS });
    const DEFAULT_TARGET_PERCENT_OF_MAX = 95;
    const MIN_STRATEGY_TARGET_PERCENT_OF_MAX = 95;
    const SERVER_RUNE_PRICE_STORE_KEY = 'retro_fm_server_last_bought_rune_prices_v1';
    const ITEM_UP_BUDGET_STORE_PREFIX = 'retro_fm_item_up_budget_v1';
    const ITEM_UP_BUDGET_UID_HISTORY_LIMIT = 64;
    const TRAINING_BATCH_CACHE_KEY = 'retro_fm_training_batch_v1';
    const TRAINING_BATCH_HISTORY_PREFIX = 'retro_fm_training_batch_history_v1';
    const TRAINING_BATCH_ARCHIVE_PREFIX = 'retro_fm_training_batch_snapshot_v1:';
    const MAX_RUNE_UNIT_PRICE = 10000;
    const RUNE_X10_SINGLE_BUY_THRESHOLD = 50000;
    const MIN_STOCK_RUN_VALUE = 30;
    const STRATEGY_RESTOCK_RESERVE_UNITS = 1;
    const STRATEGY_LARGE_STOCK_FLOOR_RATIO = 0.4;
    const STRATEGY_MAX_NO_PROGRESS_ATTEMPTS = 2;
    const LATE_ACK_RETRY_DELAYS_MS = [500, 1000, 2000];
    const MARKET_VISIT_TARGET_PER_LOCAL_DAY = 2;
    // This ledger uses the FM controller's process-scoped Cache namespace.
    // It survives controller restarts for the same game process, not a new PID.
    const MARKET_VISITS_CACHE_KEY = 'retro_fm_market_visits_v1';
    const STRATEGY_PATTERN_CACHE_KEY = 'retro_fm_strategy_patterns_v1';
    const STRATEGY_RUN_ATTEMPT_CACHE_PREFIX = 'retro_fm_training_attempt_v1:';
    const STRATEGY_PATTERN_MIN_RUNS = 3;
    const STRATEGY_PATTERN_MIN_ATTEMPTS = 3;
    const STRATEGY_PATTERN_MAX_RUN_IDS = 12;
    const STRATEGY_TRAINING_MAX_RUNS = 24;
    const STRATEGY_WEIGHT_PROFILE_VERSION = 'retro-user-supplied-v1';
    const BANK_STORAGE_QUIET_MS = 1500;
    const BANK_WITHDRAWAL_DIALOG_ID = -6;
    const BANK_WITHDRAWAL_REPLY_ID = 259;
    const BANK_TRANSFER_DELAY_MIN_MS = 1000;
    const BANK_TRANSFER_DELAY_MAX_MS = 3000;
    const BANK_CLOSE_SETTLE_MS = 10000;
    const MARKET_PURCHASE_SETTLE_MIN_MS = 2000;
    const MARKET_PURCHASE_SETTLE_MAX_MS = 3000;
    const ALLISTERIA_BANK_ROUTE = Object.freeze({
        smithmagicMapId: 8731, marketMapId: 8757, zaapiHubMapId: 4308, bankMapId: 5703,
        smithmagicExitCell: 395, bankEntryCell: 325, bankReturnCell: 351, smithmagicReturnCell: 431,
        outboundZaapiCell: 521, outboundZaapiElementId: 521,
        returnZaapiCell: 438, returnZaapiElementId: 438, zaapiSkillId: 157
    });
    // Cell 437 is a bank-room entry tile reported from the Zaapi hub and is
    // not marked as an ordinary exit in its extracted map asset.
    const ZAAPI_ROOM_ENTRY_CELLS_BY_MAP = Object.freeze({ 4308: Object.freeze([437]) });
    const PODS_MOVEMENT_RESERVE = 1;
    // organizer-dofus_get_retro_item confirms pod=1 for mapped Retro rune items.
    const RUNE_INVENTORY_POD_WEIGHT = 1;
    const WEIGHT_SCORE_NORMALIZER = 100;
    const MARKET_PURCHASE_TIERS = Object.freeze([
        Object.freeze({ marketQuantity: 1, units: 1 }),
        Object.freeze({ marketQuantity: 2, units: 10 }),
        Object.freeze({ marketQuantity: 3, units: 100 })
    ]);
    const MARKET_TOTAL_PRICE_CAPS = Object.freeze({ 1: 10000, 10: 50000, 100: 400000 });
    const MARKET_MAP_RENDER_SETTLE_MS = 2500;
    const SMITHMAGIC_POST_ARRIVAL_SETTLE_MS = 3000;
    const OPEN_MARKET_MAX_ATTEMPTS = 2;
    const OPEN_MARKET_LATE_ACK_GRACE_MS = 1500;
    const OPEN_MARKET_RETRY_DELAY_MS = 500;
    const RUNE_FUSE_DELAY_MIN_MS = 1000;
    const RUNE_FUSE_DELAY_MAX_MS = 1500;
    const MARKET_UNIT_PRICE_CAPS = Object.freeze({ 1557: MAX_RUNE_UNIT_PRICE });
    const SESSION_BUDGET_CACHE_KEY = 'retro_fm_session_budget_v1';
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
    // Only demonstrated smithmagic tool skills are listed here. Element IDs
    // remain map-provided and must be freshly observed for each map/session.
    const SMITHMAGIC_TOOL_SKILL_BY_ITEM_TYPE = Object.freeze({ 10: 164, 11: 163 });

    function maxMarketTotalPrice(units, maxUnitPrice = MAX_RUNE_UNIT_PRICE) {
        const tierCap = MARKET_TOTAL_PRICE_CAPS[units];
        const unitCap = safeInteger(maxUnitPrice);
        if (!Number.isSafeInteger(tierCap) || unitCap === null || unitCap < 1) return null;
        return Math.min(tierCap, unitCap * units);
    }
    // A recorded Allisteria belt action is reusable only on this exact map and
    // only while Map.get confirms the same interactive-cell asset.
    const CONFIRMED_SMITHMAGIC_TOOLS_BY_MAP = Object.freeze({
        8731: Object.freeze({
            10: Object.freeze({ interactiveElementId: 356, interactiveCellId: 356, skillId: 164 })
        })
    });
    const SMITHMAGIC_ITEM_TYPES = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 16, 17, 19, 82, 102, 114]);
    const SMITHMAGIC_TYPE_ALIASES = Object.freeze({
        amulet: 1, amulette: 1, ring: 9, anneau: 9, belt: 10, ceinture: 10,
        boot: 11, boots: 11, bottes: 11, cloak: 17, cape: 17, hat: 16, coiffe: 16,
        shield: 82, bouclier: 82, bow: 2, wand: 3, stick: 4, staff: 4,
        dagger: 5, sword: 6, hammer: 7, shovel: 8, axe: 19, crossbow: 102
    });
    // In the installed Retro catalog, Rune Do/item instances may encode
    // semantic Damage 0x79 as live field 0x70. Apply this only when the item
    // template declares 0x79 and no canonical 0x79 field is present.
    const RETRO_EFFECT_FIELD_ALIASES = Object.freeze({ 79: Object.freeze(['70']) });
    const ITEM_EFFECT_FIELD_ALIASES = Object.freeze({});
    // Version-specific Retro weight profile. Unknown effects deliberately
    // remain unknown; do not borrow numeric weights from another Dofus version.
    const EFFECT_WEIGHT_PER_POINT = Object.freeze({
        '6f': 100, '80': 90, '75': 51,
        '73': 30, 'b6': 30,
        '70': 20, '79': 20, 'b2': 20,
        '8a': 2,
        '7c': 3, 'b0': 3,
        '7d': 0.25, '9e': 0.25,
        'ae': 0.1,
        '76': 1, '7e': 1, '7b': 1, '77': 1,
        'd2': 4, 'd3': 4, 'd4': 4, 'd5': 4, 'd6': 4,
        'f0': 5, 'f1': 5, 'f2': 5, 'f3': 5, 'f4': 5
    });
    const RESULT_CODES = ['EC', 'SN', 'SC'];
    const ROUTE_PREFIXES = {
        open_belt: 'GA',
        open_item: 'GA',
        open_zaapi: 'GA',
        use_subway: 'Wu',
        open_bank_dialog: 'DC',
        reply_bank_dialog: 'DR',
        deposit_bank: 'EMO',
        withdraw_bank: 'EMO',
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
    // The raw-field alias above is only interpreted as catalog damage when
    // the selected item template declares 0x79 and has no live 0x79 field.
    const VERIFIED_EFFECTS = {
        '7d': { name: 'vitality', weightPerPoint: 0.25, runes: [{ templateId: 1523, name: 'Rune Vi', value: 3 }, { templateId: 1548, name: 'Rune Pa Vi', value: 10 }, { templateId: 1554, name: 'Rune Ra Vi', value: 30 }] },
        '7c': { name: 'wisdom', weightPerPoint: 3, runes: [{ templateId: 1521, name: 'Rune Sa', value: 1 }, { templateId: 1546, name: 'Rune Pa Sa', value: 3 }, { templateId: 1552, name: 'Rune Ra Sa', value: 10 }] },
        '76': { name: 'strength', weightPerPoint: 1, runes: [{ templateId: 1519, name: 'Rune Fo', value: 1 }, { templateId: 1545, name: 'Rune Pa Fo', value: 3 }, { templateId: 1551, name: 'Rune Ra Fo', value: 10 }] },
        '7e': { name: 'intelligence', weightPerPoint: 1, runes: [{ templateId: 1522, name: 'Rune Ine', value: 1 }, { templateId: 1547, name: 'Rune Pa Ine', value: 3 }, { templateId: 1553, name: 'Rune Ra Ine', value: 10 }] },
        '7b': { name: 'chance', weightPerPoint: 1, runes: [{ templateId: 1525, name: 'Rune Cha', value: 1 }, { templateId: 1550, name: 'Rune Pa Cha', value: 3 }, { templateId: 1556, name: 'Rune Ra Cha', value: 10 }] },
        '77': { name: 'agility', weightPerPoint: 1, runes: [{ templateId: 1524, name: 'Rune Age', value: 1 }, { templateId: 1549, name: 'Rune Pa Age', value: 3 }, { templateId: 1555, name: 'Rune Ra Age', value: 10 }] },
        '73': { name: 'criticalHits', weightPerPoint: 30, runes: [{ templateId: 7433, name: 'Rune Cri', value: 1 }] },
        '8a': {
            name: 'damageAugmentationPercent', weightPerPoint: 2, runes: [
                { templateId: 7436, name: 'Rune Do Per', value: 1 },
                { templateId: 10618, name: 'Rune Pa Do Per', value: 3 },
                { templateId: 10619, name: 'Rune Ra Do Per', value: 10 }
            ]
        },
        '75': { name: 'range', weightPerPoint: 51, runes: [{ templateId: 7438, name: 'Rune Po', value: 1 }] },
        '79': { name: 'damage', weightPerPoint: 20, runes: [{ templateId: 7435, name: 'Rune Do', value: 1 }] },
        'b0': {
            name: 'prospecting', weightPerPoint: 3, runes: [
                { templateId: 7451, name: 'Rune Prospe', value: 1 },
                { templateId: 10662, name: 'Rune Pa Prospe', value: 3 }
            ]
        },
        '9e': { name: 'pods', weightPerPoint: 0.25, runes: [{ templateId: 7443, name: 'Rune Pod', value: 10 }, { templateId: 7444, name: 'Rune Pa Pod', value: 30 }, { templateId: 7445, name: 'Rune Ra Pod', value: 100 }] },
        'ae': {
            name: 'initiative', weightPerPoint: 0.1, runes: [
                { templateId: 7448, name: 'Rune Ini', value: 10 },
                { templateId: 7449, name: 'Rune Pa Ini', value: 30 },
                { templateId: 7450, name: 'Rune Ra Ini', value: 100 }
            ]
        },
        'b2': { name: 'heals', weightPerPoint: 20, runes: [{ templateId: 7434, name: 'Rune So', value: 1 }] },
        'b6': { name: 'summons', weightPerPoint: 30, runes: [{ templateId: 7442, name: 'Rune Invo', value: 1 }] },
        'f0': { name: 'earthResistanceFlat', weightPerPoint: 5, runes: [{ templateId: 7455, name: 'Rune Ré Terre', value: 1 }] },
        'f1': { name: 'waterResistanceFlat', weightPerPoint: 5, runes: [{ templateId: 7454, name: 'Rune Ré Eau', value: 1 }] },
        'f2': { name: 'airResistanceFlat', weightPerPoint: 5, runes: [{ templateId: 7453, name: 'Rune Ré Air', value: 1 }] },
        'f3': { name: 'fireResistanceFlat', weightPerPoint: 5, runes: [{ templateId: 7452, name: 'Rune Ré Feu', value: 1 }] },
        'f4': { name: 'neutralResistanceFlat', weightPerPoint: 5, runes: [{ templateId: 7456, name: 'Rune Ré Neutre', value: 1 }] },
        '6f': { name: 'actionPoints', weightPerPoint: 100, runes: [{ templateId: 1557, name: 'Rune Ga Pa', value: 1 }] },
        '80': { name: 'movementPoints', weightPerPoint: 90, runes: [{ templateId: 1558, name: 'Rune Ga Pme', value: 1 }] },
        'd2': { name: 'earthResistancePercent', weightPerPoint: 4, runes: [{ templateId: 7459, name: 'Rune Ré Per Terre', value: 1 }] },
        'd3': { name: 'waterResistancePercent', weightPerPoint: 4, runes: [{ templateId: 7560, name: 'Rune Ré Per Eau', value: 1 }] },
        'd4': { name: 'airResistancePercent', weightPerPoint: 4, runes: [{ templateId: 7458, name: 'Rune Ré Per Air', value: 1 }] },
        'd5': { name: 'fireResistancePercent', weightPerPoint: 4, runes: [{ templateId: 7457, name: 'Rune Ré Per Feu', value: 1 }] },
        'd6': { name: 'neutralResistancePercent', weightPerPoint: 4, runes: [{ templateId: 7460, name: 'Rune Ré Per Neutre', value: 1 }] }
    };
    const RUNE_CATALOG = {
        1523: { name: 'Rune Vi', effectId: '7d', value: 3, weight: 0.75 },
        1524: { name: 'Rune Age', effectId: '77', value: 1, weight: 1 },
        1519: { name: 'Rune Fo', effectId: '76', value: 1, weight: 1 },
        1521: { name: 'Rune Sa', effectId: '7c', value: 1, weight: 3 },
        1522: { name: 'Rune Ine', effectId: '7e', value: 1, weight: 1 },
        1525: { name: 'Rune Cha', effectId: '7b', value: 1, weight: 1 },
        1545: { name: 'Rune Pa Fo', effectId: '76', value: 3, weight: 3 },
        1546: { name: 'Rune Pa Sa', effectId: '7c', value: 3, weight: 9 },
        1547: { name: 'Rune Pa Ine', effectId: '7e', value: 3, weight: 3 },
        1548: { name: 'Rune Pa Vi', effectId: '7d', value: 10, weight: 2.5 },
        1549: { name: 'Rune Pa Age', effectId: '77', value: 3, weight: 3 },
        1550: { name: 'Rune Pa Cha', effectId: '7b', value: 3, weight: 3 },
        1551: { name: 'Rune Ra Fo', effectId: '76', value: 10, weight: 10 },
        1552: { name: 'Rune Ra Sa', effectId: '7c', value: 10, weight: 30 },
        1553: { name: 'Rune Ra Ine', effectId: '7e', value: 10, weight: 10 },
        1554: { name: 'Rune Ra Vi', effectId: '7d', value: 30, weight: 7.5 },
        1555: { name: 'Rune Ra Age', effectId: '77', value: 10, weight: 10 },
        1556: { name: 'Rune Ra Cha', effectId: '7b', value: 10, weight: 10 },
        1557: { name: 'Rune Ga Pa', effectId: '6f', value: 1, weight: 100 },
        1558: { name: 'Rune Ga Pme', effectId: '80', value: 1, weight: 90 },
        7433: { name: 'Rune Cri', effectId: '73', value: 1, weight: 30 },
        7434: { name: 'Rune So', effectId: 'b2', value: 1, weight: 20 },
        7435: { name: 'Rune Do', effectId: '79', value: 1, weight: 20 },
        7436: { name: 'Rune Do Per', effectId: '8a', value: 1, weight: 2 },
        7438: { name: 'Rune Po', effectId: '75', value: 1, weight: 51 },
        7442: { name: 'Rune Invo', effectId: 'b6', value: 1, weight: 30 },
        7443: { name: 'Rune Pod', effectId: '9e', value: 10, weight: 2.5 },
        7444: { name: 'Rune Pa Pod', effectId: '9e', value: 30, weight: 7.5 },
        7445: { name: 'Rune Ra Pod', effectId: '9e', value: 100, weight: 25 },
        7448: { name: 'Rune Ini', effectId: 'ae', value: 10, weight: 1 },
        7449: { name: 'Rune Pa Ini', effectId: 'ae', value: 30, weight: 3 },
        7450: { name: 'Rune Ra Ini', effectId: 'ae', value: 100, weight: 10 },
        7451: { name: 'Rune Prospe', effectId: 'b0', value: 1, weight: 3 },
        7452: { name: 'Rune Ré Feu', effectId: 'f3', value: 1, weight: 5 },
        7453: { name: 'Rune Ré Air', effectId: 'f2', value: 1, weight: 5 },
        7454: { name: 'Rune Ré Eau', effectId: 'f1', value: 1, weight: 5 },
        7455: { name: 'Rune Ré Terre', effectId: 'f0', value: 1, weight: 5 },
        7456: { name: 'Rune Ré Neutre', effectId: 'f4', value: 1, weight: 5 },
        7457: { name: 'Rune Ré Per Feu', effectId: 'd5', value: 1, weight: 4 },
        7458: { name: 'Rune Ré Per Air', effectId: 'd4', value: 1, weight: 4 },
        7459: { name: 'Rune Ré Per Terre', effectId: 'd2', value: 1, weight: 4 },
        7460: { name: 'Rune Ré Per Neutre', effectId: 'd6', value: 1, weight: 4 },
        7560: { name: 'Rune Ré Per Eau', effectId: 'd3', value: 1, weight: 4 },
        10618: { name: 'Rune Pa Do Per', effectId: '8a', value: 3, weight: 6 },
        10619: { name: 'Rune Ra Do Per', effectId: '8a', value: 10, weight: 20 },
        10662: { name: 'Rune Pa Prospe', effectId: 'b0', value: 3, weight: 9 }
    };
    const UNRESOLVED_RUNE_TEMPLATES = {};
    const ROUTES = {
        inventory: ['Items.onAdd', 'Items.onChange', 'Items.onRemove', 'Items.onQuantity', 'Items.onMovement'],
        inventoryWeight: 'Items.onWeight',
        openAck: 'Exchange.onCreate',
        exchangeList: 'Exchange.onList',
        storageMovement: 'Exchange.onStorageMovement',
        moveAck: 'Exchange.onLocalMovement',
        dialogOpenAck: 'Dialog.onCreate',
        dialogQuestion: 'Dialog.onQuestion',
        subwayList: 'Subway.onCreate',
        subwayUseError: 'Subway.onUseError',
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
        inventoryWeight: null,
        inventoryWeightObservedAt: null,
        inventoryWeightStale: true,
        exchangeOpen: false,
        exchangeOpenedAt: null,
        exchangeItems: {},
        bankOpen: false,
        bankSessionId: 0,
        bankOpenedAt: null,
        bankDialogOpen: false,
        bankItems: [],
        bankStorageListObservedAt: null,
        bankStorageSessionId: null,
        bankInventoryKnown: false,
        bankInventoryObservedAt: null,
        bankRevision: 0,
        bankQuestion: null,
        subwayDestinations: [],
        marketOpen: false,
        marketOpenedAt: null,
        marketTypeId: null,
        marketTypeTemplates: [],
        marketListings: null,
        marketAveragePrice: null,
        marketServerMovement: null,
        lastMarketPurchase: null,
        unresolvedMarketPurchases: [],
        marketVisitActive: false,
        marketVisitDayKey: null,
        podsObservedAt: null,
        podsObservedCurrent: null,
        purchasedPodsSinceObservation: 0,
        lastPodCapacityCheck: null,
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
            level: 182,
            statsTemplate: EXAMPLE_BELT_STATS_TEMPLATE,
            effectAliases: ITEM_EFFECT_FIELD_ALIASES[EXAMPLE_BELT_TEMPLATE_ID] || {},
            effectPriorities: {},
            effectWeightOverrides: {},
            runeWeightOverrides: {},
            targetPercentOfMax: DEFAULT_TARGET_PERCENT_OF_MAX,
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
        lastBuyRunesBatch: null,
        lastBankWithdrawal: null,
        preparation: { status: 'idle', startedAt: null, finishedAt: null, request: null, result: null, error: null },
        reliquatEstimate: 0,
        reliquatConfidence: 'unverified',
        lastWeightSnapshot: null,
        sessionBudget: null,
        itemUpBudget: null,
        trainingBatch: { status: 'idle', batchId: null, startedAt: null, finishedAt: null, currentPosition: 0, selectedItems: [], results: [], preparation: null, fatalError: null },
        pending: null,
        history: []
    };
    const pendingAckWaiters = new Set();
    let optimizationRunning = false;
    let buyRunesRunning = false;
    let prepRunning = false;
    let trainingBatchRunning = false;
    let trainingBatchPromise = null;
    let strategyCompletionPromise = null;

    function safeInteger(value) {
        if (Number.isSafeInteger(value)) return value;
        if (typeof value === 'string' && /^-?\d+$/.test(value)) {
            const parsed = Number(value);
            return Number.isSafeInteger(parsed) ? parsed : null;
        }
        return null;
    }

    function currentServerName() {
        try {
            const value = Net.getStore()?.server;
            if (typeof value === 'string' && value.trim()) return value.trim().toLowerCase();
        } catch (_) { }
        return null;
    }

    function serverRunePriceStore() {
        const saved = PersistentCache.get(SERVER_RUNE_PRICE_STORE_KEY, null);
        if (!saved || saved.version !== 1 || !saved.servers || typeof saved.servers !== 'object') {
            return { version: 1, updatedAt: null, servers: {} };
        }
        return saved;
    }

    function serverRunePriceEntries(serverName = currentServerName()) {
        if (!serverName) return {};
        const store = serverRunePriceStore();
        const entries = store.servers[serverName];
        return entries && typeof entries === 'object' ? entries : {};
    }

    function serverRunePriceView(serverName = currentServerName()) {
        return {
            server: serverName,
            source: 'last_confirmed_market_purchase',
            pricesByTemplateId: clone(serverRunePriceEntries(serverName))
        };
    }

    function recordServerRunePrice(templateId, chargedKamas, quantity, details = {}) {
        const serverName = currentServerName();
        const safeTemplateId = safeInteger(templateId);
        const safeQuantity = safeInteger(quantity);
        const safeChargedKamas = safeInteger(chargedKamas);
        if (!serverName || safeTemplateId === null || safeQuantity === null || safeQuantity <= 0 ||
            safeChargedKamas === null || safeChargedKamas < 0) return null;

        const store = serverRunePriceStore();
        store.servers[serverName] ||= {};
        const boughtAt = safeInteger(details.boughtAt) ?? Date.now();
        const previous = store.servers[serverName][String(safeTemplateId)];
        if (safeInteger(previous?.lastBoughtAt) !== null && previous.lastBoughtAt > boughtAt) return previous;
        const record = {
            templateId: safeTemplateId,
            unitPriceKamas: safeChargedKamas / safeQuantity,
            totalPriceKamas: safeChargedKamas,
            quantity: safeQuantity,
            marketQuantity: safeInteger(details.marketQuantity),
            listingUid: safeInteger(details.listingUid),
            lastBoughtAt: boughtAt,
            source: 'last_confirmed_market_purchase'
        };
        store.servers[serverName][String(safeTemplateId)] = record;
        store.updatedAt = Date.now();
        PersistentCache.set(SERVER_RUNE_PRICE_STORE_KEY, store);
        return record;
    }

    function lastBoughtRunePrice(templateId) {
        const serverName = currentServerName();
        let record = serverRunePriceEntries(serverName)[String(templateId)];
        const ledger = state.sessionBudget?.ledger || [];
        for (let index = ledger.length - 1; index >= 0; index--) {
            const entry = ledger[index];
            if (entry?.type === 'rune_purchase' && safeInteger(entry.templateId) === templateId && Number.isFinite(entry.unitPrice)) {
                if (!record || (safeInteger(entry.at) ?? 0) > (safeInteger(record.lastBoughtAt) ?? 0)) {
                    const quantity = Math.max(1, safeInteger(entry.quantity) ?? 1);
                    const chargedKamas = safeInteger(entry.chargedKamas) ?? Math.round(entry.unitPrice * quantity);
                    record = recordServerRunePrice(templateId, chargedKamas, quantity, {
                        marketQuantity: entry.marketQuantity, listingUid: entry.listingUid, boughtAt: entry.at
                    });
                }
                break;
            }
        }
        if (record && Number.isFinite(record.unitPriceKamas) && record.unitPriceKamas >= 0) {
            return { unitPriceKamas: record.unitPriceKamas, source: 'server_last_bought', server: serverName, record: clone(record) };
        }
        // Until this server has a confirmed purchase price for a rune, value it
        // at the hard legal unit-price ceiling so the item budget cannot
        // underestimate an unpriced fusion.
        return { unitPriceKamas: MAX_RUNE_UNIT_PRICE, source: 'hard_unit_price_cap_fallback', server: serverName, record: null };
    }

    function itemUpBudgetDefaultKamas(templateId) {
        return safeInteger(DEFAULT_ITEM_UP_BUDGET_KAMAS_BY_TEMPLATE_ID[templateId]) ?? DEFAULT_MAX_ITEM_UP_BUDGET_KAMAS;
    }

    function normalizeItemUpBudgetId(value, templateId, initialUid) {
        if (value === undefined || value === null || value === '') return `item:${templateId}:${initialUid}`;
        if (typeof value !== 'string' || !value.trim() || value.trim().length > 128) {
            return { error: 'itemBudgetId must be a non-empty string of at most 128 characters.' };
        }
        return value.trim();
    }

    function itemUpBudgetPrefix(serverName, templateId) {
        const characterId = safeInteger(cachedWorldState()?.character?.identity?.id);
        const characterKey = characterId === null ? 'character-unknown' : `character-${characterId}`;
        return `${ITEM_UP_BUDGET_STORE_PREFIX}:${serverName || 'server-unknown'}:${characterKey}:${templateId}:`;
    }

    function itemUpBudgetStorageKey(serverName, templateId, itemBudgetId) {
        return `${itemUpBudgetPrefix(serverName, templateId)}${encodeURIComponent(itemBudgetId)}`;
    }

    function itemUpBudgetLedgerForId(templateId, itemBudgetId) {
        const key = itemUpBudgetStorageKey(currentServerName(), templateId, itemBudgetId);
        const ledger = PersistentCache.get(key, null);
        return ledger?.version === 1 && ledger.templateId === templateId && ledger.itemBudgetId === itemBudgetId
            ? { key, ledger } : null;
    }

    function itemUpBudgetHasConsumedRunes(ledger) {
        return Object.values(ledger?.consumedRuneCounts || {}).some(quantity => (safeInteger(quantity) ?? 0) > 0);
    }

    function recordItemUpBudgetIdentity(templateId, itemBudgetId, item, source = 'inventory_observed') {
        const uid = safeInteger(item?.uid);
        const fingerprint = itemIdentityFingerprint(item);
        if (uid === null || fingerprint === null) return null;
        const saved = itemUpBudgetLedgerForId(templateId, itemBudgetId);
        if (!saved || saved.ledger.identityLockActive === false) return null;
        const ledger = saved.ledger;
        const history = Array.isArray(ledger.uidHistory) ? ledger.uidHistory.map(entry => ({
            uid: safeInteger(entry?.uid),
            firstObservedAt: safeInteger(entry?.firstObservedAt),
            observedAt: safeInteger(entry?.observedAt),
            source: typeof entry?.source === 'string' ? entry.source : null
        })).filter(entry => entry.uid !== null) : [];
        const previousUid = safeInteger(ledger.lastTargetUid);
        if (previousUid !== null && previousUid !== uid && !history.some(entry => safeInteger(entry.uid) === previousUid)) {
            history.push({ uid: previousUid, observedAt: ledger.updatedAt ?? Date.now(), source: 'previous_last_target' });
        }
        let currentEntry = history.find(entry => safeInteger(entry.uid) === uid);
        if (!currentEntry) {
            currentEntry = { uid, firstObservedAt: Date.now(), observedAt: Date.now(), source };
            history.push(currentEntry);
        } else {
            currentEntry.observedAt = Date.now();
            currentEntry.source = source;
        }
        if (history.length > ITEM_UP_BUDGET_UID_HISTORY_LIMIT) history.splice(0, history.length - ITEM_UP_BUDGET_UID_HISTORY_LIMIT);
        ledger.uidHistory = history;
        if (safeInteger(ledger.initialUid) === uid && !ledger.initialFingerprint) ledger.initialFingerprint = fingerprint;
        ledger.lastTargetUid = uid;
        ledger.lastTargetFingerprint = fingerprint;
        ledger.lastTargetIdentityObservedAt = Date.now();
        ledger.lastTargetIdentitySource = source;
        ledger.updatedAt = Date.now();
        PersistentCache.set(saved.key, ledger);
        if (state.itemUpBudget?.itemBudgetId === itemBudgetId) state.itemUpBudget = clone(itemUpBudgetView(ledger));
        return ledger;
    }

    function resolveItemUpBudgetTarget(templateId, itemBudgetId, candidates, fallbackFingerprint = null, preferredUid = null) {
        const saved = itemUpBudgetLedgerForId(templateId, itemBudgetId);
        const ledger = saved?.ledger ?? null;
        const lastUid = safeInteger(ledger?.lastTargetUid);
        const directUid = ledger ? lastUid : safeInteger(preferredUid);
        const exact = directUid === null ? null : candidates.find(item => item.uid === directUid) || null;
        if (exact) {
            if (ledger) recordItemUpBudgetIdentity(templateId, itemBudgetId, exact, 'resume_uid_match');
            return { status: 'matched', item: exact, source: 'uid' };
        }

        const fingerprints = [];
        if (typeof ledger?.lastTargetFingerprint === 'string' && ledger.lastTargetFingerprint) {
            fingerprints.push(ledger.lastTargetFingerprint);
        }
        if (ledger && !itemUpBudgetHasConsumedRunes(ledger)) {
            if (typeof ledger.initialFingerprint === 'string') fingerprints.push(ledger.initialFingerprint);
            if (typeof fallbackFingerprint === 'string') fingerprints.push(fallbackFingerprint);
        }
        if (!ledger && typeof fallbackFingerprint === 'string' && fallbackFingerprint) fingerprints.push(fallbackFingerprint);
        const uniqueFingerprints = [...new Set(fingerprints)];
        for (const fingerprint of uniqueFingerprints) {
            const matches = candidates.filter(item => itemIdentityFingerprint(item) === fingerprint);
            if (matches.length === 1) {
                if (ledger) recordItemUpBudgetIdentity(templateId, itemBudgetId, matches[0], 'resume_fingerprint_match');
                return { status: 'matched', item: matches[0], source: 'fingerprint' };
            }
            if (matches.length > 1) return {
                status: 'ambiguous', fingerprint, candidateUids: matches.map(item => item.uid),
                reason: `Multiple current items match the saved fingerprint for itemBudgetId ${itemBudgetId}.`
            };
        }
        return {
            status: 'missing', expectedUid: safeInteger(ledger?.lastTargetUid),
            fingerprintAvailable: uniqueFingerprints.length > 0,
            reason: ledger
                ? `The saved itemBudgetId ${itemBudgetId} does not uniquely match a current ${templateId} item by UID or recorded fingerprint.`
                : `No current ${templateId} item matches the selected item's saved fingerprint.`
        };
    }

    function trainingBatchHistoryStoragePrefix() {
        const characterId = safeInteger(cachedWorldState()?.character?.identity?.id);
        const characterKey = characterId === null ? 'character-unknown' : `character-${characterId}`;
        return `${TRAINING_BATCH_HISTORY_PREFIX}:${currentServerName() || 'server-unknown'}:${characterKey}:`;
    }

    function trainingBatchHistoryStorageKey(batchId) {
        return `${trainingBatchHistoryStoragePrefix()}${encodeURIComponent(batchId)}`;
    }

    function findRunningTrainingBatchHistory() {
        const prefix = trainingBatchHistoryStoragePrefix();
        return PersistentCache.keys().map(key => ({ key, batch: PersistentCache.get(key, null) }))
            .filter(entry => entry.key.startsWith(prefix) && entry.batch?.version === 1 && entry.batch.status === 'running')
            .sort((a, b) => (safeInteger(b.batch.updatedAt) ?? 0) - (safeInteger(a.batch.updatedAt) ?? 0))[0]?.batch ?? null;
    }

    function findItemUpBudgetIdByTarget(templateId, targetUid, targetItem = null) {
        const prefix = itemUpBudgetPrefix(currentServerName(), templateId);
        const entries = [];
        for (const key of PersistentCache.keys()) {
            if (!key.startsWith(prefix)) continue;
            const saved = PersistentCache.get(key, null);
            if (saved?.version === 1 && saved.templateId === templateId && saved.identityLockActive !== false &&
                typeof saved.itemBudgetId === 'string') entries.push({ key, ledger: saved });
        }
        const exact = entries.filter(entry => safeInteger(entry.ledger.lastTargetUid) === targetUid);
        if (exact.length === 1) return exact[0].ledger.itemBudgetId;
        if (exact.length > 1) return { error: `Current item UID ${targetUid} is assigned to multiple active item-up budgets.` };
        const fingerprint = itemIdentityFingerprint(targetItem);
        if (!fingerprint) return null;
        const matching = entries.filter(entry => entry.ledger.lastTargetFingerprint === fingerprint);
        const currentFingerprintMatches = itemsForTemplate(templateId)
            .filter(item => itemIdentityFingerprint(item) === fingerprint);
        if (matching.length && currentFingerprintMatches.length > 1) return {
            error: `Current item fingerprint matches multiple inventory UIDs (${currentFingerprintMatches.map(item => item.uid).join(', ')}); an existing item-up budget cannot be assigned safely.`
        };
        if (matching.length > 1) return {
            error: `Current item UID ${targetUid} matches multiple active item-up budget fingerprints; select an unambiguous item identity.`
        };
        if (matching.length === 1) {
            recordItemUpBudgetIdentity(templateId, matching[0].ledger.itemBudgetId, targetItem, 'budget_lookup_fingerprint_match');
            return matching[0].ledger.itemBudgetId;
        }
        return null;
    }

    function resolveItemUpBudgetId(value, templateId, targetUid) {
        const requested = value === undefined || value === null || value === ''
            ? null : normalizeItemUpBudgetId(value, templateId, targetUid);
        if (requested?.error) return requested;
        const targetItem = state.inventory.items.find(item => item.uid === targetUid && item.templateId === templateId) || null;
        const stateBudgetExact = state.itemUpBudget?.identityLockActive !== false && state.itemUpBudget?.templateId === templateId &&
            safeInteger(state.itemUpBudget.lastTargetUid) === targetUid;
        const stateBudgetFingerprint = state.itemUpBudget?.identityLockActive !== false && state.itemUpBudget?.templateId === templateId &&
            targetItem && state.itemUpBudget.lastTargetFingerprint === itemIdentityFingerprint(targetItem);
        if (!stateBudgetExact && stateBudgetFingerprint &&
            itemsForTemplate(templateId).filter(item => itemIdentityFingerprint(item) === itemIdentityFingerprint(targetItem)).length > 1) {
            return { error: `Current item UID ${targetUid} has an ambiguous fingerprint for active item-up budget ${state.itemUpBudget.itemBudgetId}.` };
        }
        const stateBudgetId = stateBudgetExact || stateBudgetFingerprint ? state.itemUpBudget.itemBudgetId : null;
        const foundBudgetId = stateBudgetId || findItemUpBudgetIdByTarget(templateId, targetUid, targetItem);
        if (foundBudgetId?.error) return foundBudgetId;
        const existingBudgetId = foundBudgetId;
        if (existingBudgetId) {
            if (requested && requested !== existingBudgetId) {
                return { error: `Current item UID ${targetUid} already belongs to itemBudgetId ${existingBudgetId}; a new ID cannot reset its item-up budget.` };
            }
            return existingBudgetId;
        }
        return requested || normalizeItemUpBudgetId(undefined, templateId, targetUid);
    }

    function resolveItemUpBudgetLimit(templateId, value) {
        const defaultKamas = itemUpBudgetDefaultKamas(templateId);
        if (value === undefined || value === null) return { maxItemUpBudgetKamas: defaultKamas, defaultKamas };
        const requested = safeInteger(value);
        if (requested === null || requested < 0) {
            return { error: 'maxItemUpBudgetKamas must be a non-negative safe integer.' };
        }
        return { maxItemUpBudgetKamas: requested, defaultKamas };
    }

    function resolveSessionBudgetKamas(request, defaultKamas) {
        const hasSessionBudget = request.sessionBudgetKamas !== undefined;
        const hasLegacyBudget = request.budgetKamas !== undefined;
        const explicitValue = hasSessionBudget ? request.sessionBudgetKamas : request.budgetKamas;
        if (hasSessionBudget && hasLegacyBudget) {
            const sessionValue = safeInteger(request.sessionBudgetKamas);
            const legacyValue = safeInteger(request.budgetKamas);
            if (sessionValue === null || legacyValue === null || sessionValue !== legacyValue) {
                return { error: 'Supply one sessionBudgetKamas value; if budgetKamas is also supplied, the values must match.' };
            }
        }
        if (hasSessionBudget || hasLegacyBudget) {
            const requested = safeInteger(explicitValue);
            if (requested === null || requested < 0 || requested > state.kamas || requested > MAX_FM_RUN_BUDGET_KAMAS) {
                return { error: `sessionBudgetKamas must be non-negative, no greater than the fresh wallet or the ${MAX_FM_RUN_BUDGET_KAMAS}-Kamas session ceiling.` };
            }
            return { sessionBudgetKamas: requested, budgetKamas: requested, source: 'explicit' };
        }
        const derived = Number.isFinite(defaultKamas) && defaultKamas >= 0 ? Math.floor(defaultKamas) : 0;
        const sessionBudgetKamas = Math.min(derived, state.kamas, MAX_FM_RUN_BUDGET_KAMAS);
        return { sessionBudgetKamas, budgetKamas: sessionBudgetKamas, source: 'item_up_cap_times_item_count' };
    }

    function itemUpBudgetPriceValuation(ledger, projectedTemplateId = null) {
        const counts = { ...(ledger?.consumedRuneCounts || {}) };
        if (projectedTemplateId !== null) {
            const key = String(projectedTemplateId);
            counts[key] = (counts[key] || 0) + 1;
        }
        const byTemplateId = {};
        let totalKamas = 0;
        for (const [templateIdText, count] of Object.entries(counts)) {
            const templateId = safeInteger(templateIdText);
            if (templateId === null || !Number.isFinite(count) || count <= 0) continue;
            const quote = lastBoughtRunePrice(templateId);
            const costKamas = count * quote.unitPriceKamas;
            byTemplateId[templateIdText] = {
                count, unitPriceKamas: quote.unitPriceKamas, priceSource: quote.source, costKamas
            };
            totalKamas += costKamas;
        }
        return { totalKamas, byTemplateId };
    }

    function itemUpBudgetView(ledger) {
        if (!ledger) return null;
        const currentPriceValuation = itemUpBudgetPriceValuation(ledger);
        const budgetValuationKamas = Math.max(ledger.spentRuneCostKamas, currentPriceValuation.totalKamas);
        return {
            version: ledger.version,
            server: ledger.server,
            templateId: ledger.templateId,
            itemBudgetId: ledger.itemBudgetId,
            initialUid: ledger.initialUid,
            lastTargetUid: ledger.lastTargetUid,
            hasInitialFingerprint: typeof ledger.initialFingerprint === 'string',
            hasCurrentFingerprint: typeof ledger.lastTargetFingerprint === 'string',
            uidHistory: (ledger.uidHistory || []).map(entry => ({
                uid: safeInteger(entry?.uid), firstObservedAt: safeInteger(entry?.firstObservedAt),
                observedAt: safeInteger(entry?.observedAt), source: entry?.source ?? null
            })).filter(entry => entry.uid !== null),
            identityLockActive: ledger.identityLockActive !== false,
            identityLockReleasedAt: safeInteger(ledger.identityLockReleasedAt),
            identityLockReleasedByBatchId: ledger.identityLockReleasedByBatchId ?? null,
            maxItemUpBudgetKamas: ledger.maxItemUpBudgetKamas,
            spentRuneCostKamas: ledger.spentRuneCostKamas,
            currentLastBoughtPriceValuationKamas: currentPriceValuation.totalKamas,
            currentLastBoughtPriceByTemplateId: currentPriceValuation.byTemplateId,
            budgetValuationKamas,
            remainingRuneCostBudgetKamas: Math.max(0, ledger.maxItemUpBudgetKamas - budgetValuationKamas),
            consumedRuneCounts: clone(ledger.consumedRuneCounts),
            runeCostKamasByTemplateId: clone(ledger.runeCostKamasByTemplateId),
            runIds: ledger.runIds.slice(),
            updatedAt: ledger.updatedAt
        };
    }

    function beginItemUpBudget({ templateId, itemBudgetId, initialUid, initialItem, maxItemUpBudgetKamas, runId }) {
        const serverName = currentServerName();
        const storeKey = itemUpBudgetStorageKey(serverName, templateId, itemBudgetId);
        let saved = PersistentCache.get(storeKey, null);
        const currentItem = initialItem || state.inventory.items.find(item => item.uid === safeInteger(initialUid) && item.templateId === templateId) || null;
        const initialFingerprint = itemIdentityFingerprint(currentItem);
        let ledger;
        if (saved && saved.version === 1 && saved.templateId === templateId && saved.itemBudgetId === itemBudgetId) {
            if (safeInteger(saved.lastTargetUid) !== safeInteger(initialUid)) {
                const sameLastItem = initialFingerprint && saved.lastTargetFingerprint === initialFingerprint;
                const sameUnfusedItem = initialFingerprint && !itemUpBudgetHasConsumedRunes(saved) &&
                    saved.initialFingerprint === initialFingerprint;
                if (!sameLastItem && !sameUnfusedItem) return {
                    error: `Item-up budget ${itemBudgetId} points to UID ${saved.lastTargetUid}; current UID ${initialUid} could not be matched by its saved item fingerprint.`
                };
                recordItemUpBudgetIdentity(templateId, itemBudgetId, currentItem, 'strategy_resume_fingerprint_match');
                saved = PersistentCache.get(storeKey, saved);
            }
            if (currentItem) recordItemUpBudgetIdentity(templateId, itemBudgetId, currentItem, 'strategy_start');
            saved = PersistentCache.get(storeKey, saved);
            ledger = saved;
            ledger.runIds = Array.isArray(ledger.runIds) ? ledger.runIds : [];
            ledger.consumedRuneCounts ||= {};
            ledger.runeCostKamasByTemplateId ||= {};
            ledger.priceSources ||= {};
            if (ledger.identityLockActive === false) {
                ledger.identityLockActive = true;
                ledger.identityLockReacquiredAt = Date.now();
                ledger.identityLockReacquiredByRunId = runId;
            }
            ledger.maxItemUpBudgetKamas = maxItemUpBudgetKamas;
            if (!ledger.runIds.includes(runId)) ledger.runIds.push(runId);
        } else {
            ledger = {
                version: 1,
                server: serverName,
                characterId: safeInteger(cachedWorldState()?.character?.identity?.id),
                templateId,
                itemBudgetId,
                initialUid,
                lastTargetUid: initialUid,
                initialFingerprint,
                lastTargetFingerprint: initialFingerprint,
                uidHistory: initialUid === null || initialFingerprint === null ? [] : [{
                    uid: initialUid, firstObservedAt: Date.now(),
                    observedAt: Date.now(), source: 'strategy_start'
                }],
                identityLockActive: true,
                identityLockReleasedAt: null,
                identityLockReleasedByBatchId: null,
                maxItemUpBudgetKamas,
                spentRuneCostKamas: 0,
                consumedRuneCounts: {},
                runeCostKamasByTemplateId: {},
                priceSources: {},
                runIds: [runId],
                updatedAt: Date.now()
            };
        }
        ledger.updatedAt = Date.now();
        PersistentCache.set(storeKey, ledger);
        return { key: storeKey, ledger };
    }

    function releaseItemUpBudgetIdentityLock(templateId, itemBudgetId, batchId, reason) {
        const key = itemUpBudgetStorageKey(currentServerName(), templateId, itemBudgetId);
        const ledger = PersistentCache.get(key, null);
        if (!ledger || ledger.version !== 1 || ledger.templateId !== templateId || ledger.itemBudgetId !== itemBudgetId ||
            ledger.identityLockActive === false) return null;
        ledger.identityLockActive = false;
        ledger.identityLockReleasedAt = Date.now();
        ledger.identityLockReleasedByBatchId = batchId;
        ledger.identityLockReleaseReason = reason;
        ledger.updatedAt = Date.now();
        PersistentCache.set(key, ledger);
        if (state.itemUpBudget?.itemBudgetId === itemBudgetId) state.itemUpBudget = clone(itemUpBudgetView(ledger));
        for (const result of state.trainingBatch?.results || []) {
            if (result.itemBudgetId === itemBudgetId && result.itemUpBudget) {
                result.itemUpBudget = clone(itemUpBudgetView(ledger));
            }
        }
        return { itemBudgetId, lastTargetUid: ledger.lastTargetUid, releasedAt: ledger.identityLockReleasedAt };
    }

    function activeItemUpBudgetLedgerByTarget(templateId, targetItem, allCandidates = []) {
        const prefix = itemUpBudgetPrefix(currentServerName(), templateId);
        const entries = PersistentCache.keys().filter(key => key.startsWith(prefix)).map(key => ({
            key, ledger: PersistentCache.get(key, null)
        })).filter(entry => entry.ledger?.version === 1 && entry.ledger.templateId === templateId &&
            entry.ledger.identityLockActive !== false)
            .sort((a, b) => (safeInteger(b.ledger.updatedAt) ?? 0) - (safeInteger(a.ledger.updatedAt) ?? 0));
        const targetUid = safeInteger(targetItem?.uid);
        const exact = entries.filter(entry => safeInteger(entry.ledger.lastTargetUid) === targetUid);
        if (exact.length === 1) return exact;
        if (exact.length > 1) return [];
        const fingerprint = itemIdentityFingerprint(targetItem);
        if (!fingerprint || allCandidates.filter(item => itemIdentityFingerprint(item) === fingerprint).length !== 1) return [];
        const matching = entries.filter(entry => entry.ledger.lastTargetFingerprint === fingerprint ||
            (!itemUpBudgetHasConsumedRunes(entry.ledger) && entry.ledger.initialFingerprint === fingerprint));
        if (matching.length === 1) {
            recordItemUpBudgetIdentity(templateId, matching[0].ledger.itemBudgetId, targetItem, 'legacy_budget_fingerprint_match');
            matching[0].ledger = PersistentCache.get(matching[0].key, matching[0].ledger);
            return matching;
        }
        return [];
    }

    function releaseLegacyCompletedBatchBudgetLocks(templateId, candidates, selectedItems, nextBatchId) {
        if (!Array.isArray(candidates) || !candidates.length || selectedItems.length !== candidates.length) return [];
        const selectedUids = new Set(selectedItems.map(item => item.uid));
        if (candidates.some(item => !selectedUids.has(item.uid))) return [];
        const terminalItemStatuses = new Set([
            'target_reached', 'item_up_budget_exhausted', 'no_legal_rune', 'weight_profile_incomplete',
            'stagnant_effect', 'strategy_timeout', 'total_timeout', 'price_cap_exceeded', 'budget_exhausted',
            'out_of_stock', 'restock_blocked', 'restock_incomplete', 'restock_timeout'
        ]);
        const owners = candidates.map(item => {
            const entry = activeItemUpBudgetLedgerByTarget(templateId, item, candidates)
                .find(candidate => typeof candidate.ledger.itemBudgetId === 'string' &&
                    candidate.ledger.itemBudgetId.startsWith('FM_Training-') &&
                    terminalItemStatuses.has(candidate.ledger.lastRunStatus));
            if (!entry) return null;
            const initialUid = safeInteger(entry.ledger.initialUid);
            if (initialUid === null) return null;
            const suffix = `:${templateId}:${initialUid}`;
            if (!entry.ledger.itemBudgetId.endsWith(suffix)) return null;
            const ownerBatchId = entry.ledger.itemBudgetId.slice(0, -suffix.length);
            const manifest = PersistentCache.get(trainingBatchHistoryStorageKey(ownerBatchId), null);
            if (manifest && manifest.status !== 'completed') return null;
            return { item, entry, ownerBatchId, hasManifest: manifest?.status === 'completed' };
        });
        if (owners.some(owner => !owner) || new Set(owners.map(owner => owner.ownerBatchId)).size !== 1) return [];
        const ownerBatchId = owners[0].ownerBatchId;
        // Before completion manifests existed, a terminal legacy batch can only
        // be inferred safely when every current item of this template was in it.
        if (!owners.every(owner => owner.hasManifest) && candidates.length !== itemsForTemplate(templateId).length) return [];
        return owners.map(({ item, entry }) => releaseItemUpBudgetIdentityLock(
            templateId, entry.ledger.itemBudgetId, nextBatchId,
            `legacy_completed_batch_released:${ownerBatchId}`
        )).filter(Boolean);
    }

    function releaseTerminalTrainingBatchBudgetLocks(batch) {
        const releasedAt = Date.now();
        const releasedItemBudgetIds = [];
        for (const item of batch.selectedItems || []) {
            const result = releaseItemUpBudgetIdentityLock(batch.templateId, item.itemBudgetId, batch.batchId,
                'training_batch_completed');
            if (result) releasedItemBudgetIds.push(item.itemBudgetId);
        }
        batch.budgetLocksReleasedAt = releasedAt;
        batch.releasedItemBudgetIds = releasedItemBudgetIds;
    }

    function recordItemUpFusion(ledger, templateId, targetUidAfter, priceQuote) {
        const runeKey = String(templateId);
        ledger.consumedRuneCounts[runeKey] = (ledger.consumedRuneCounts[runeKey] || 0) + 1;
        const cost = Number(priceQuote.unitPriceKamas);
        ledger.runeCostKamasByTemplateId[runeKey] = (ledger.runeCostKamasByTemplateId[runeKey] || 0) + cost;
        ledger.spentRuneCostKamas += cost;
        ledger.priceSources[runeKey] = priceQuote.source;
        const safeTargetUidAfter = safeInteger(targetUidAfter);
        if (safeTargetUidAfter !== null) ledger.lastTargetUid = safeTargetUidAfter;
        ledger.updatedAt = Date.now();
    }

    function strategyStockUpTarget(estimatedUnitsNeeded) {
        const estimated = Math.max(0, safeInteger(estimatedUnitsNeeded) ?? 0);
        if (estimated === 0) return 0;
        const necessaryQuantity = estimated + STRATEGY_RESTOCK_RESERVE_UNITS;
        return necessaryQuantity > MIN_STOCK_RUN_VALUE
            ? Math.ceil(necessaryQuantity * STRATEGY_LARGE_STOCK_FLOOR_RATIO)
            : necessaryQuantity;
    }

    function clone(value) {
        if (value === undefined) return undefined;
        return JSON.parse(JSON.stringify(value));
    }

    function emptyStrategyPatternStore() {
        return { version: 1, profession: 'smithmagic', updatedAt: Date.now(), runs: [], patterns: {} };
    }

    function loadStrategyPatternStore() {
        const saved = Cache.get(STRATEGY_PATTERN_CACHE_KEY, null);
        if (!saved || saved.version !== 1 || saved.profession !== 'smithmagic' ||
            !Array.isArray(saved.runs) || !saved.patterns || typeof saved.patterns !== 'object') {
            return emptyStrategyPatternStore();
        }
        const store = clone(saved);
        let recoveredInterruptedRun = false;
        for (const run of store.runs) {
            if (run?.status === 'running') {
                run.status = 'interrupted';
                run.interruptedAt = Date.now();
                recoveredInterruptedRun = true;
            }
        }
        if (recoveredInterruptedRun) Cache.set(STRATEGY_PATTERN_CACHE_KEY, store);
        return store;
    }

    const strategyPatternStore = loadStrategyPatternStore();

    function patternAttemptCacheKey(runId, attemptIndex) {
        return `${STRATEGY_RUN_ATTEMPT_CACHE_PREFIX}${runId}:${attemptIndex}`;
    }

    function patternIsConfirmed(pattern) {
        return !!pattern && pattern.runCount >= STRATEGY_PATTERN_MIN_RUNS &&
            pattern.attemptCount >= STRATEGY_PATTERN_MIN_ATTEMPTS;
    }

    function strategyPatternView(includeLatestAttempts = false) {
        const patterns = Object.values(strategyPatternStore.patterns).map(pattern => ({
            key: pattern.key, scope: pattern.scope, itemTemplateId: pattern.itemTemplateId ?? null,
            effectId: pattern.effectId, runeTemplateId: pattern.runeTemplateId,
            context: clone(pattern.context), runCount: pattern.runCount, attemptCount: pattern.attemptCount,
            confirmed: patternIsConfirmed(pattern), outcomes: clone(pattern.outcomes),
            targetProgressRate: pattern.attemptCount ? pattern.targetProgressAttempts / pattern.attemptCount : 0,
            meanTargetGainWeight: pattern.attemptCount ? pattern.targetGainWeight / pattern.attemptCount : 0,
            meanCollateralLossWeight: pattern.attemptCount ? pattern.collateralLossWeight / pattern.attemptCount : 0,
            meanNetWeightDelta: pattern.attemptCount ? pattern.netWeightDelta / pattern.attemptCount : 0,
            meanReliquatDelta: pattern.attemptCount ? pattern.reliquatDelta / pattern.attemptCount : 0,
            meanUnitCostKamas: pattern.costSamples ? pattern.unitCostKamas / pattern.costSamples : null
        }));
        const runs = strategyPatternStore.runs.map(run => ({
            runId: run.runId, trainingSessionId: run.trainingSessionId ?? null,
            itemTemplateId: run.itemTemplateId, itemUidAtStart: run.itemUidAtStart,
            itemName: run.itemName, targetPercentOfMax: run.targetPercentOfMax,
            patternScope: run.patternScope ?? 'profession',
            status: run.status, startedAt: run.startedAt, finishedAt: run.finishedAt ?? null,
            attemptCount: run.attemptCount || 0, restockCount: run.restockCount || 0,
            retryCycles: run.retryCycles || 0, finalStatus: run.finalStatus ?? null,
            finalReason: run.finalReason ?? null,
            itemBudgetId: run.itemBudgetId ?? null,
            maxItemUpBudgetKamas: run.maxItemUpBudgetKamas ?? null,
            itemUpBudget: clone(run.itemUpBudget ?? null)
        }));
        let latestRun = null;
        const latest = strategyPatternStore.runs[strategyPatternStore.runs.length - 1];
        if (latest) {
            latestRun = clone(latest);
            if (includeLatestAttempts) {
                latestRun.attempts = [];
                for (let index = 1; index <= (latest.attemptCount || 0); index++) {
                    const attempt = Cache.get(patternAttemptCacheKey(latest.runId, index), null);
                    if (attempt) latestRun.attempts.push(attempt);
                }
            }
        }
        return {
            version: strategyPatternStore.version,
            profession: strategyPatternStore.profession,
            updatedAt: strategyPatternStore.updatedAt,
            runCount: runs.length,
            patternCount: patterns.length,
            confirmedPatternCount: patterns.filter(pattern => pattern.confirmed).length,
            minimumIndependentRuns: STRATEGY_PATTERN_MIN_RUNS,
            patterns, runs, latestRun
        };
    }

    function trainingSessionId(value) {
        if (value === undefined || value === null || value === '') return { value: null, error: null };
        if (typeof value !== 'string' || !value.trim() || value.trim().length > 128) {
            return { value: null, error: 'trainingSessionId must be a non-empty string of at most 128 characters.' };
        }
        return { value: value.trim(), error: null };
    }

    function persistStrategyRun(progress, status, reason = null, finalPlan = null) {
        if (!progress?.runId) return null;
        let run = strategyPatternStore.runs.find(candidate => candidate.runId === progress.runId);
        const previouslyPersisted = run?.attemptCount || 0;
        const attempts = Array.isArray(progress.attempts) ? progress.attempts : [];
        for (let index = previouslyPersisted; index < attempts.length; index++) {
            const attempt = attempts[index];
            Cache.set(patternAttemptCacheKey(progress.runId, index + 1), clone(attempt));
        }
        run = {
            ...(run || {}),
            runId: progress.runId,
            trainingSessionId: progress.trainingSessionId ?? null,
            patternScope: progress.patternScope ?? 'profession',
            itemTemplateId: progress.targetTemplateId ?? state.target.templateId,
            itemUidAtStart: progress.initialTargetUid ?? run?.itemUidAtStart ?? null,
            itemName: state.target.name,
            targetPercentOfMax: progress.targetPercentOfMax ?? state.target.targetPercentOfMax ?? DEFAULT_TARGET_PERCENT_OF_MAX,
            targetStatsAtStart: progress.initialTargetStats ?? run?.targetStatsAtStart ?? null,
            startingKamas: progress.startingKamas ?? run?.startingKamas ?? null,
            endingKamas: state.kamas,
            kamasSpent: state.sessionBudget?.spentKamas ?? 0,
            itemBudgetId: progress.itemBudgetId ?? run?.itemBudgetId ?? null,
            maxItemUpBudgetKamas: progress.maxItemUpBudgetKamas ?? run?.maxItemUpBudgetKamas ?? null,
            itemUpBudget: clone(progress.itemUpBudget ?? run?.itemUpBudget ?? null),
            startingRuneQuantities: clone(progress.startingRuneQuantities ?? run?.startingRuneQuantities ?? {}),
            purchasedRunes: clone(state.sessionBudget?.purchasedRunes ?? {}),
            consumedRunes: clone(state.sessionBudget?.consumedRunes ?? {}),
            weightProfileVersion: STRATEGY_WEIGHT_PROFILE_VERSION,
            protocolMappingVersion: getMappingInfo()?.protocolStatus?.mappingVersion ?? null,
            startedAt: progress.startedAt ?? run?.startedAt ?? Date.now(),
            updatedAt: Date.now(),
            finishedAt: status === 'running' ? null : Date.now(),
            status,
            finalStatus: status === 'running' ? null : status,
            finalReason: status === 'running' ? null : reason,
            attemptCount: attempts.length,
            restockCount: progress.restocks?.length || 0,
            retryCycles: progress.retryCycles || 0,
            restocks: clone(progress.restocks || []),
            bankWithdrawals: clone(progress.bankWithdrawals || []),
            stockChecks: clone(progress.stockChecks || []),
            finalEffects: finalPlan?.effects
                ? finalPlan.effects.map(effect => ({
                    effectId: effect.effectId, name: effect.name, current: effect.current,
                    goal: effect.goal, status: effect.status
                }))
                : (run?.finalEffects || null)
        };
        const existingIndex = strategyPatternStore.runs.findIndex(candidate => candidate.runId === progress.runId);
        if (existingIndex >= 0) strategyPatternStore.runs[existingIndex] = run;
        else strategyPatternStore.runs.push(run);
        if (status !== 'running' && run.patternsApplied !== true) {
            for (const attempt of attempts) {
                for (const entry of attempt.patternKeys || []) {
                    const key = entry?.key;
                    if (typeof key !== 'string' || !key) continue;
                    const profile = strategyPatternStore.patterns[key] || {
                        key, scope: entry.scope, itemTemplateId: entry.scope === 'item' ? run.itemTemplateId : null,
                        effectId: attempt.effectId, runeTemplateId: attempt.runeTemplateId,
                        context: clone(attempt.patternContext), runIds: [], runCount: 0,
                        attemptCount: 0, outcomes: { EC: 0, SN: 0, SC: 0 },
                        targetProgressAttempts: 0, targetGainWeight: 0,
                        collateralLossWeight: 0, netWeightDelta: 0, reliquatDelta: 0,
                        runeWeightTotal: 0, unitCostKamas: 0, costSamples: 0
                    };
                    if (!profile.runIds.includes(progress.runId)) {
                        profile.runIds.push(progress.runId);
                        if (profile.runIds.length > STRATEGY_PATTERN_MAX_RUN_IDS) profile.runIds.shift();
                        profile.runCount += 1;
                    }
                    profile.attemptCount += 1;
                    const outcomeCode = attempt.outcome?.code;
                    if (Object.prototype.hasOwnProperty.call(profile.outcomes, outcomeCode)) profile.outcomes[outcomeCode] += 1;
                    if (Number(attempt.targetDelta) > 0) profile.targetProgressAttempts += 1;
                    profile.targetGainWeight += Number(attempt.targetGainWeight) || 0;
                    profile.collateralLossWeight += Number(attempt.collateralLossWeight) || 0;
                    profile.netWeightDelta += Number(attempt.netWeightDelta) || 0;
                    profile.reliquatDelta += Number(attempt.reliquat?.delta) || 0;
                    profile.runeWeightTotal += Number(attempt.runeWeight) || 0;
                    if (Number.isFinite(attempt.runeUnitPriceKamas) &&
                        ['server_last_bought', 'local_confirmed_purchase'].includes(attempt.runeUnitPriceSource)) {
                        profile.unitCostKamas += attempt.runeUnitPriceKamas;
                        profile.costSamples += 1;
                    }
                    profile.updatedAt = Date.now();
                    strategyPatternStore.patterns[key] = profile;
                }
            }
            run.patternsApplied = true;
            strategyPatternStore.runs[existingIndex >= 0 ? existingIndex : strategyPatternStore.runs.length - 1] = run;
        }
        if (strategyPatternStore.runs.length > STRATEGY_TRAINING_MAX_RUNS) {
            strategyPatternStore.runs.splice(0, strategyPatternStore.runs.length - STRATEGY_TRAINING_MAX_RUNS);
        }
        strategyPatternStore.updatedAt = Date.now();
        Cache.set(STRATEGY_PATTERN_CACHE_KEY, clone(strategyPatternStore));
        return run;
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

    function itemIdentityFingerprint(item) {
        const templateId = safeInteger(item?.templateId);
        if (templateId === null) return null;
        const quantity = safeInteger(item?.quantity) ?? 1;
        const stats = String(item?.stats || '').split(',').map(value => value.trim()).filter(Boolean).sort();
        // Position is deliberately excluded: equipment may be equipped, staged,
        // deposited, or returned while remaining the same logical item.
        return JSON.stringify([1, templateId, quantity, stats]);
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

    function retroStorageSnapshotItems(packet) {
        if (Array.isArray(packet?.items)) {
            const items = packet.items.map(itemCopy);
            return items.every(Boolean) ? items : null;
        }
        const segments = retroPacketSegments(packet);
        if (!segments) return String(packet?.raw || '') === 'EL' || String(packet?.payload || '') === '' ? [] : null;
        const values = [];
        const visit = value => {
            if (Array.isArray(value)) { for (const item of value) visit(item); return; }
            if (typeof value === 'string' && value) values.push(value);
        };
        visit(segments);
        const items = [];
        for (const value of values) {
            for (let raw of value.split(';').filter(Boolean)) {
                if (raw[0] === 'O') raw = raw.slice(1);
                const parsed = itemCopy(parseRetroItemWire(raw));
                if (!parsed) return null;
                items.push(parsed);
            }
        }
        return items;
    }

    function storageMovementData(packet) {
        const segments = retroPacketSegments(packet);
        const payload = String(packet?.payload || '');
        const match = payload.match(/^(?:O)?([+-])(\d+)\|(\d+)\|(\d+)\|(.*)$/s);
        if (match) return {
            sign: match[1], uid: Number(match[2]), quantity: Number(match[3]),
            templateId: Number(match[4]), stats: match[5]
        };
        const compactRemoval = payload.match(/^(?:O)?-(\d+)$/);
        if (compactRemoval && state.bankOpen) {
            const uid = safeInteger(compactRemoval[1]);
            const cached = uid === null ? null : state.bankItems.find(item => item.uid === uid);
            const expected = state.pending?.expectedBankMovement;
            const templateId = cached?.templateId ?? (expected?.uid === uid ? expected.templateId : null);
            if (uid !== null && safeInteger(templateId) !== null) {
                return { sign: '-', uid, quantity: 0, templateId: safeInteger(templateId), stats: cached?.stats || '' };
            }
        }
        if (Array.isArray(segments) && segments.length >= 4) {
            const first = String(segments[0]).match(/^(?:O)?([+-])(\d+)$/);
            const quantity = safeInteger(segments[1]), templateId = safeInteger(segments[2]);
            if (first && quantity !== null && templateId !== null) return {
                sign: first[1], uid: Number(first[2]), quantity, templateId, stats: String(segments[3] ?? '')
            };
        }
        return null;
    }

    function dialogQuestionData(packet) {
        const segments = retroPacketSegments(packet);
        const values = [];
        const visit = value => {
            if (Array.isArray(value)) { for (const item of value) visit(item); return; }
            const parsed = safeInteger(typeof value === 'string' ? value.trim() : value);
            if (parsed !== null) values.push(parsed);
        };
        visit(segments);
        if (!values.length) {
            for (const value of String(packet?.payload || '').split(/[;|]/)) {
                const parsed = safeInteger(value.trim());
                if (parsed !== null) values.push(parsed);
            }
        }
        if (values.length < 2) return null;
        return { questionId: values[0], replyIds: [...new Set(values.slice(1))] };
    }

    function subwayDestinationIds(packet) {
        const segments = retroPacketSegments(packet);
        if (!Array.isArray(segments) || segments.length < 2) return [];
        return [...new Set(segments.slice(1).map(segment => {
            const value = Array.isArray(segment) ? segment[0] : String(segment).split(';')[0];
            return safeInteger(value);
        }).filter(value => value !== null && value >= 0))];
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
        state.bankOpen = false;
        state.bankSessionId = 0;
        state.bankOpenedAt = null;
        state.bankDialogOpen = false;
        state.bankItems = [];
        state.bankStorageListObservedAt = null;
        state.bankStorageSessionId = null;
        state.bankInventoryKnown = false;
        state.bankInventoryObservedAt = null;
        state.bankRevision = 0;
        state.lastBankWithdrawal = null;
        state.bankQuestion = null;
        state.subwayDestinations = [];
        state.marketOpen = false;
        state.marketOpenedAt = null;
        state.marketTypeId = null;
        state.marketTypeTemplates = [];
        state.marketListings = null;
        state.marketAveragePrice = null;
        state.marketServerMovement = null;
        state.lastMarketPurchase = null;
        state.marketVisitActive = false;
        state.marketVisitDayKey = null;
        state.inventoryWeight = null;
        state.inventoryWeightObservedAt = null;
        state.inventoryWeightStale = true;
        state.podsObservedAt = null;
        state.podsObservedCurrent = null;
        state.purchasedPodsSinceObservation = 0;
        state.lastPodCapacityCheck = null;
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
        state.lastBuyRunesBatch = null;
        state.preparation = { status: 'idle', startedAt: null, finishedAt: null, request: null, result: null, error: null };
        prepRunning = false;
        state.reliquatEstimate = 0;
        state.reliquatConfidence = 'unverified';
        state.lastWeightSnapshot = null;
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
        const initialWeight = world?.character?.inventoryWeight;
        state.inventoryWeight = initialWeight ? clone(initialWeight) : null;
        state.inventoryWeightObservedAt = safeInteger(world?.character?.inventoryWeightObservedAt ?? initialWeight?.observedAt);
        state.inventoryWeightStale = world?.character?.inventoryWeightStale !== false ||
            safeInteger(initialWeight?.currentValue ?? initialWeight?.current) === null ||
            safeInteger(initialWeight?.maxValue ?? initialWeight?.max) === null;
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
    restoreSessionBudget();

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

    function persistSessionBudget() {
        if (!state.sessionBudget) return;
        Cache.set(SESSION_BUDGET_CACHE_KEY, clone(state.sessionBudget));
        const batch = state.trainingBatch;
        if (!batch?.batchId || batch.status !== 'running') return;
        const historyKey = trainingBatchHistoryStorageKey(batch.batchId);
        const history = PersistentCache.get(historyKey, null);
        if (!history || history.status !== 'running') return;
        history.sessionBudget = clone(state.sessionBudget);
        history.updatedAt = Date.now();
        PersistentCache.set(historyKey, history);
    }

    function restoreSessionBudget() {
        const saved = Cache.get(SESSION_BUDGET_CACHE_KEY, null);
        if (saved && saved.version === 1 && Number.isSafeInteger(saved.startingKamas) &&
            Number.isSafeInteger(saved.spentKamas) && saved.spentKamas >= 0 && Array.isArray(saved.ledger)) {
            state.sessionBudget = clone(saved);
            state.sessionBudget.startingKamas = Math.min(state.sessionBudget.startingKamas, MAX_FM_RUN_BUDGET_KAMAS);
            state.sessionBudget.sessionBudgetKamas = state.sessionBudget.startingKamas;
            state.sessionBudget.maxBudgetKamas = MAX_FM_RUN_BUDGET_KAMAS;
            state.sessionBudget.maxRuneUnitPrice = MAX_RUNE_UNIT_PRICE;
            state.sessionBudget.maxMarketTotalPriceByUnits = clone(MARKET_TOTAL_PRICE_CAPS);
            persistSessionBudget();
        }
    }

    function localDayKey(timestamp = Date.now()) {
        const date = new Date(timestamp);
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        return `${date.getFullYear()}-${month}-${day}`;
    }

    function marketVisitLedger() {
        const today = localDayKey();
        const saved = Cache.get(MARKET_VISITS_CACHE_KEY, null);
        if (saved && saved.version === 1 && saved.dayKey === today && Number.isSafeInteger(saved.visits) && saved.visits >= 0) {
            return saved;
        }
        const reset = { version: 1, dayKey: today, visits: 0, history: [] };
        Cache.set(MARKET_VISITS_CACHE_KEY, reset);
        return reset;
    }

    function marketVisitAvailable() {
        const ledger = marketVisitLedger();
        hydrateActiveMarketVisit(ledger);
        if (state.marketVisitActive && state.marketVisitDayKey === ledger.dayKey) {
            return {
                allowed: true, existingVisit: true, ledger, target: MARKET_VISIT_TARGET_PER_LOCAL_DAY,
                overTarget: ledger.visits > MARKET_VISIT_TARGET_PER_LOCAL_DAY
            };
        }
        return {
            allowed: true,
            existingVisit: false,
            ledger,
            target: MARKET_VISIT_TARGET_PER_LOCAL_DAY,
            overTarget: ledger.visits >= MARKET_VISIT_TARGET_PER_LOCAL_DAY,
            remainingTowardTarget: Math.max(0, MARKET_VISIT_TARGET_PER_LOCAL_DAY - ledger.visits)
        };
    }

    function recordMarketVisit(originMapId, marketMapId, exitCell, kind = 'smithmagic_outbound') {
        const ledger = marketVisitLedger();
        if (state.marketVisitActive && state.marketVisitDayKey === ledger.dayKey) return ledger;
        ledger.visits += 1;
        ledger.history ||= [];
        ledger.history.push({
            originMapId: safeInteger(originMapId), marketMapId: safeInteger(marketMapId),
            exitCell: safeInteger(exitCell), kind, at: Date.now()
        });
        ledger.activeVisit = {
            dayKey: ledger.dayKey, originMapId: safeInteger(originMapId),
            marketMapId: safeInteger(marketMapId), enteredAt: Date.now()
        };
        if (ledger.history.length > 10) ledger.history = ledger.history.slice(-10);
        Cache.set(MARKET_VISITS_CACHE_KEY, ledger);
        state.marketVisitActive = true;
        state.marketVisitDayKey = ledger.dayKey;
        return ledger;
    }

    function finishMarketVisit() {
        const ledger = marketVisitLedger();
        if (ledger.activeVisit) {
            delete ledger.activeVisit;
            Cache.set(MARKET_VISITS_CACHE_KEY, ledger);
        }
        state.marketVisitActive = false;
        state.marketVisitDayKey = null;
    }

    function hydrateActiveMarketVisit(ledger) {
        const active = ledger?.activeVisit;
        const mapId = currentMapIdFromCache();
        if (!active || active.dayKey !== ledger.dayKey || mapId === null) return;
        if (mapId === safeInteger(active.marketMapId)) {
            state.marketVisitActive = true;
            state.marketVisitDayKey = ledger.dayKey;
            return;
        }
        state.marketVisitActive = false;
        state.marketVisitDayKey = null;
        delete ledger.activeVisit;
        Cache.set(MARKET_VISITS_CACHE_KEY, ledger);
    }

    function marketVisitView() {
        const ledger = marketVisitLedger();
        hydrateActiveMarketVisit(ledger);
        return {
            localDate: ledger.dayKey,
            visits: ledger.visits,
            dailyTarget: MARKET_VISIT_TARGET_PER_LOCAL_DAY,
            targetEnforced: false,
            overTarget: ledger.visits > MARKET_VISIT_TARGET_PER_LOCAL_DAY,
            remainingTowardTarget: Math.max(0, MARKET_VISIT_TARGET_PER_LOCAL_DAY - ledger.visits),
            activeVisit: state.marketVisitActive && state.marketVisitDayKey === ledger.dayKey
        };
    }

    function inventoryPodSnapshot(request = {}) {
        const weight = state.inventoryWeight;
        const rawCurrent = safeInteger(weight?.currentValue ?? weight?.current);
        const rawMax = safeInteger(weight?.maxValue ?? weight?.max);
        const current = rawCurrent !== null && rawCurrent >= 0 ? rawCurrent : null;
        const observedMax = rawMax !== null && rawMax > 0 ? rawMax : null;
        const observedAt = safeInteger(state.inventoryWeightObservedAt ?? weight?.observedAt);
        const ageMs = observedAt === null ? null : Date.now() - observedAt;
        const weightStale = state.inventoryWeightStale === true;
        const reportedValues = Array.isArray(weight?.reportedValues) ? clone(weight.reportedValues) : null;
        const rawWeightPacket = typeof weight?.raw === 'string' ? weight.raw : null;
        if (observedAt !== null && current !== null && state.podsObservedAt === null) {
            state.podsObservedAt = observedAt;
            state.podsObservedCurrent = current;
            state.purchasedPodsSinceObservation = 0;
        } else if (observedAt !== null && current !== null && observedAt > state.podsObservedAt) {
            const observedIncrease = state.podsObservedCurrent === null
                ? 0 : Math.max(0, current - state.podsObservedCurrent);
            state.purchasedPodsSinceObservation = Math.max(0, state.purchasedPodsSinceObservation - observedIncrease);
            state.podsObservedAt = observedAt;
            state.podsObservedCurrent = current;
        }
        const effectiveCurrent = current === null ? null : current + state.purchasedPodsSinceObservation;
        const requestedMax = request.maxPods === undefined ? null : safeInteger(request.maxPods);
        if (request.maxPods !== undefined && (requestedMax === null || requestedMax < 1)) {
            return { status: 'invalid', reason: 'maxPods must be a positive integer.' };
        }
        const liveCapacityValid = current !== null && observedMax !== null && current <= observedMax;
        const max = liveCapacityValid
            ? (requestedMax === null ? observedMax : Math.min(observedMax, requestedMax))
            : (requestedMax !== null && effectiveCurrent !== null && requestedMax >= effectiveCurrent ? requestedMax : null);
        if (effectiveCurrent === null || max === null || weightStale || ageMs === null || ageMs < 0) {
            return {
                status: 'unknown', current: effectiveCurrent, observedCurrent: current,
                currentValue: effectiveCurrent, maxValue: max,
                observedMax, requestedMax, observedAt, ageMs, stale: weightStale,
                reportedValues, raw: rawWeightPacket,
                reason: weightStale
                    ? 'Inventory pod weight is stale for the current character/session.'
                    : ageMs === null || ageMs < 0
                        ? 'Inventory pod weight is missing a valid observation timestamp.'
                        : 'Current inventory pod weight and a valid maximum are required before rune purchases.'
            };
        }
        return {
            status: 'known', current: effectiveCurrent, observedCurrent: current,
            max, observedMax, requestedMax, observedAt, ageMs,
            currentValue: effectiveCurrent, maxValue: max, stale: false,
            reportedValues, raw: rawWeightPacket,
            source: liveCapacityValid
                ? (requestedMax === null ? 'Items.onWeight' : requestedMax < observedMax ? 'Items.onWeight_capped_by_request' : 'Items.onWeight_verified_against_request')
                : 'user_override_for_invalid_live_max',
            free: Math.max(0, max - effectiveCurrent)
        };
    }

    function runeInventoryPodWeight(templateId) {
        return RUNE_CATALOG[templateId] ? RUNE_INVENTORY_POD_WEIGHT : null;
    }

    function checkPurchasePodCapacity(requests, options = {}) {
        const snapshot = inventoryPodSnapshot(options);
        state.lastPodCapacityCheck = clone(snapshot);
        if (snapshot.status === 'invalid') return { ok: false, status: 'invalid_max_pods', reason: snapshot.reason, snapshot };
        if (snapshot.status !== 'known') return { ok: false, status: 'pod_capacity_unknown', snapshot };
        let podsNeeded = 0;
        for (const request of requests) {
            const templateId = safeInteger(request.templateId), quantity = safeInteger(request.quantity);
            const podWeight = templateId === null ? null : runeInventoryPodWeight(templateId);
            if (quantity === null || quantity < 1 || podWeight === null) {
                return { ok: false, status: 'pod_capacity_unknown', snapshot, reason: 'Rune pod weight is unavailable for a requested template.' };
            }
            podsNeeded += quantity * podWeight;
        }
        const remainingAfterPurchase = snapshot.max - snapshot.current - podsNeeded;
        if (remainingAfterPurchase < PODS_MOVEMENT_RESERVE) {
            return {
                ok: false, status: 'pod_capacity_insufficient', snapshot, podsNeeded,
                movementReserve: PODS_MOVEMENT_RESERVE, remainingAfterPurchase: Math.max(0, remainingAfterPurchase),
                reason: `The planned rune stock-up would leave fewer than ${PODS_MOVEMENT_RESERVE} free pod(s); no purchase was sent.`
            };
        }
        return { ok: true, snapshot, podsNeeded, movementReserve: PODS_MOVEMENT_RESERVE, remainingAfterPurchase };
    }

    function allocateBankWithdrawalsWithinPods(requests, bankItems, availablePods) {
        const rows = requests.map((request, index) => {
            const templateId = safeInteger(request.templateId);
            const bankQuantity = (bankItems || []).filter(item => item.templateId === templateId)
                .reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0);
            return {
                index, templateId, requestedQuantity: request.quantity,
                bankQuantity, availableQuantity: Math.min(request.quantity, bankQuantity), allocated: 0
            };
        }).filter(row => row.availableQuantity > 0);
        let capacity = Math.max(0, safeInteger(availablePods) ?? 0);

        function distribute(targetForRow) {
            while (capacity > 0) {
                const active = rows.filter(row => targetForRow(row) > row.allocated);
                if (!active.length) break;
                const roundCapacity = capacity;
                const totalRemaining = active.reduce((sum, row) => sum + targetForRow(row) - row.allocated, 0);
                let distributed = 0;
                const fractions = [];
                for (const row of active) {
                    const remaining = targetForRow(row) - row.allocated;
                    const exactShare = roundCapacity * remaining / totalRemaining;
                    const units = Math.min(remaining, Math.floor(exactShare));
                    if (units > 0) {
                        row.allocated += units;
                        capacity -= units;
                        distributed += units;
                    }
                    fractions.push({ row, fraction: exactShare - Math.floor(exactShare) });
                }
                if (capacity > 0) {
                    fractions.sort((a, b) => b.fraction - a.fraction || a.row.index - b.row.index);
                    for (const { row } of fractions) {
                        if (capacity <= 0) break;
                        if (row.allocated >= targetForRow(row)) continue;
                        row.allocated += 1;
                        capacity -= 1;
                        distributed += 1;
                    }
                }
                if (distributed === 0) break;
            }
        }

        const minimumTargets = rows.map(row => ({
            row, target: Math.min(row.availableQuantity, MIN_STOCK_RUN_VALUE)
        }));
        const totalMinimum = minimumTargets.reduce((sum, entry) => sum + entry.target, 0);
        if (totalMinimum <= capacity) {
            for (const entry of minimumTargets) {
                entry.row.allocated = entry.target;
                capacity -= entry.target;
            }
        } else {
            distribute(row => Math.min(row.availableQuantity, MIN_STOCK_RUN_VALUE));
        }
        if (capacity > 0) distribute(row => row.availableQuantity);

        const withdrawals = rows.filter(row => row.allocated > 0)
            .sort((a, b) => a.index - b.index)
            .map(row => ({ templateId: row.templateId, quantity: row.allocated }));
        const capacityDeferredRequests = rows.filter(row => row.availableQuantity > row.allocated)
            .map(row => ({ type: row.templateId, quantity: row.availableQuantity - row.allocated }));
        const bankShortageRequests = requests.map(request => {
            const row = rows.find(candidate => candidate.templateId === request.templateId);
            const available = row?.availableQuantity ?? 0;
            return { type: request.templateId, quantity: Math.max(0, request.quantity - available) };
        }).filter(request => request.quantity > 0);
        return { withdrawals, capacityDeferredRequests, bankShortageRequests, availablePods: availablePods - capacity };
    }

    function recordRunePodsAdded(templateId, quantity, beforeSnapshot) {
        const podWeight = runeInventoryPodWeight(templateId);
        if (podWeight === null || !Number.isSafeInteger(quantity) || quantity <= 0) return;
        const weight = state.inventoryWeight;
        const observedAt = safeInteger(state.inventoryWeightObservedAt ?? weight?.observedAt);
        const observedCurrent = safeInteger(weight?.currentValue ?? weight?.current);
        const expected = quantity * podWeight;
        if (observedAt !== null && beforeSnapshot?.observedAt !== null &&
            (observedAt > beforeSnapshot.observedAt || (observedCurrent !== null && beforeSnapshot?.observedCurrent !== null && observedCurrent > beforeSnapshot.observedCurrent)) &&
            observedCurrent !== null && beforeSnapshot?.observedCurrent !== null) {
            const observedIncrease = Math.max(0, observedCurrent - beforeSnapshot.observedCurrent);
            state.purchasedPodsSinceObservation = Math.max(0,
                (beforeSnapshot.purchasedPodsSinceObservation || 0) + expected - observedIncrease);
            state.podsObservedAt = observedAt;
            state.podsObservedCurrent = observedCurrent;
            return;
        }
        state.purchasedPodsSinceObservation += expected;
    }

    function sessionBudgetTotalCashOutflow() {
        if (!state.sessionBudget) return 0;
        const observedStartingKamas = safeInteger(state.sessionBudget.observedStartingKamas ?? state.sessionBudget.startingKamas);
        const observedKamas = safeInteger(state.kamas);
        const walletOutflow = observedStartingKamas !== null && observedKamas !== null
            ? Math.max(0, observedStartingKamas - observedKamas) : 0;
        return Math.max(safeInteger(state.sessionBudget.spentKamas) ?? 0, walletOutflow);
    }

    function sessionBudgetRemaining() {
        refreshKamas();
        if (state.kamas === null) return null;
        if (!state.sessionBudget?.active) return Math.min(state.kamas, MAX_FM_RUN_BUDGET_KAMAS);
        const budgetCeiling = Math.min(state.sessionBudget.startingKamas, MAX_FM_RUN_BUDGET_KAMAS);
        return Math.max(0, Math.min(state.kamas, budgetCeiling - sessionBudgetTotalCashOutflow()));
    }

    function sessionBudgetView() {
        if (!state.sessionBudget) return null;
        refreshInventory();
        const currentKamas = refreshKamas();
        const totalCashOutflow = sessionBudgetTotalCashOutflow();
        return {
            ...clone(state.sessionBudget),
            currentKamas,
            cashAvailable: sessionBudgetRemaining(),
            totalCashOutflow,
            untrackedCashOutflow: Math.max(0, totalCashOutflow - (safeInteger(state.sessionBudget.spentKamas) ?? 0)),
            currentRuneInventory: runeQuantities()
        };
    }

    function beginSessionBudget(request = {}) {
        refreshInventory();
        refreshKamas();
        if (state.inventory.stale || state.kamas === null) {
            return commandResult('begin_session_budget', 'blocked', { reason: 'Fresh authoritative inventory and Account stats are required to snapshot the session cash cap.' });
        }
        if (state.pending || optimizationRunning || buyRunesRunning) {
            return commandResult('begin_session_budget', 'blocked', { reason: 'Wait for the active FM operation to finish before opening a new session cash cap.' });
        }
        if (state.sessionBudget?.active && request.replace !== true) {
            return commandResult('begin_session_budget', 'budget_already_active', { sessionBudget: sessionBudgetView() });
        }
        const budgetKamas = request.budgetKamas === undefined
            ? Math.min(state.kamas, MAX_FM_RUN_BUDGET_KAMAS) : safeInteger(request.budgetKamas);
        if (budgetKamas === null || budgetKamas < 0 || budgetKamas > state.kamas || budgetKamas > MAX_FM_RUN_BUDGET_KAMAS) {
            return invalid('begin_session_budget', `sessionBudgetKamas must be non-negative, no greater than the fresh Kamas balance or the ${MAX_FM_RUN_BUDGET_KAMAS}-Kamas session cap.`);
        }
        state.sessionBudget = {
            version: 1,
            name: 'Session Total Budget',
            active: true,
            startedAt: Date.now(),
            startingKamas: budgetKamas,
            sessionBudgetKamas: budgetKamas,
            sessionBudgetSource: request.sessionBudgetSource || 'explicit_session_cap',
            itemUpBudgetKamas: safeInteger(request.itemUpBudgetKamas),
            itemCount: safeInteger(request.itemCount),
            maxBudgetKamas: MAX_FM_RUN_BUDGET_KAMAS,
            observedStartingKamas: state.kamas,
            spentKamas: 0,
            startingRuneInventory: runeQuantities(),
            purchasedRunes: {},
            consumedRunes: {},
            ledger: [],
            maxRuneUnitPrice: MAX_RUNE_UNIT_PRICE,
            maxMarketTotalPriceByUnits: clone(MARKET_TOTAL_PRICE_CAPS)
        };
        persistSessionBudget();
        return commandResult('begin_session_budget', 'budget_started', { sessionBudget: sessionBudgetView() });
    }

    function endSessionBudget() {
        if (!state.sessionBudget) return commandResult('end_session_budget', 'no_active_budget');
        if (state.pending || optimizationRunning || buyRunesRunning) {
            return commandResult('end_session_budget', 'blocked', { reason: 'Wait for the active FM operation to finish before closing the session cash cap.' });
        }
        state.sessionBudget.active = false;
        state.sessionBudget.endedAt = Date.now();
        persistSessionBudget();
        return commandResult('end_session_budget', 'budget_closed', { sessionBudget: sessionBudgetView() });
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
                : operation === 'open_item' ? { requestExample: 'GA500<interactiveElementId>;<confirmed skillId>', clientPayloadExample: 'GA500356;<164 or 163>', serverAckRoute: 'Exchange.onCreate', serverAckExample: 'ECK3|3;<same skillId>' }
                    : operation === 'fuse_once' ? { requestExample: 'EK' }
                        : operation === 'close' ? { requestExample: 'EV' }
                            : operation === 'open_market' ? { requestExample: 'ER11|-1', serverAckRoute: 'Exchange.onCreate', serverAckExample: 'ECK11|1,10,100;78;...' }
                                : operation === 'market_type_list' ? { requestExample: 'EHT78', serverAckRoute: 'Exchange.onBigStoreTypeItemsList', serverAckExample: 'EHL78|<templateId>;...' }
                                    : operation === 'market_items_list' ? { requestExample: 'EHl<templateId>', serverAckRoute: 'Exchange.onBigStoreItemsList' }
                                        : operation === 'market_average_price' ? { requestExample: 'EHP<templateId>', serverAckRoute: 'Exchange.onItemMiddlePriceInBigStore' }
                                            : operation === 'buy_rune' ? { requestExample: 'EHB<listingUid>|<tier 1/2/3>|<bundleTotalPrice>', serverAckRoute: 'Exchange.onBigStoreItemsMovement', inventoryAckRoute: 'Items.onQuantity/Items.onAdd', currencyAckRoute: 'Account.onStats' }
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
        const sendSpec = protocol.smithmagicOutgoing?.[operation] || protocol.marketOutgoing?.[operation] ||
            protocol.bankOutgoing?.[operation] || (operation === 'deposit_bank' ? protocol.bankOutgoing?.withdraw_bank : null);
        const expectedPrefix = ROUTE_PREFIXES[operation];
        if (!sendSpec || sendSpec.route !== route || sendSpec.message !== handler.message || sendSpec.prefix !== expectedPrefix ||
            !sendSpec.fields || typeof sendSpec.fields !== 'object') {
            return {
                allowed: false, route, message: handler.message,
                reason: `Mapped message '${handler.message}' has no exact command-field mapping for '${operation}'.`
            };
        }
        if (operation === 'open_belt' && (sendSpec.fixedFields?.actionCode !== 500 || sendSpec.fixedFields?.skillId !== 164 ||
            sendSpec.fields.interactiveElementId !== 'interactiveElementId')) {
            return {
                allowed: false, route, message: handler.message,
                reason: 'The open mapping must use observed action code 500, the recorded interactiveElementId, and confirmed skill ID 164.'
            };
        }
        if (operation === 'open_item' && (sendSpec.fixedFields?.actionCode !== 500 ||
            sendSpec.fields.interactiveElementId !== 'interactiveElementId' || sendSpec.fields.skillId !== 'skillId')) {
            return {
                allowed: false, route, message: handler.message,
                reason: 'Generic smithmagic open must use action code 500 with a current interactiveElementId and an item-type-mapped skillId.'
            };
        }
        if (operation === 'open_zaapi' && (sendSpec.fixedFields?.actionCode !== 500 ||
            sendSpec.fields.interactiveElementId !== 'interactiveElementId' || sendSpec.fields.skillId !== 'skillId')) {
            return { allowed: false, route, message: handler.message, reason: 'Zaapi use must use the observed action code 500, current interactive element ID and skill ID 157.' };
        }
        if (operation === 'open_market' && (sendSpec.prefix !== 'ER1' || sendSpec.fixedFields?.requestType !== 1 ||
            sendSpec.fields.targetId !== 'targetId')) {
            return { allowed: false, route, message: handler.message, reason: 'Big Store open requires the observed ER11|-1 request shape.' };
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
            return { allowed: false, route, message: handler.message, reason: 'Rune purchases must use the observed EHB listing UID, market-tier quantity, and total-price fields.' };
        }
        if (operation === 'use_subway' && (sendSpec.prefix !== 'Wu' || sendSpec.fields.mapId !== 'mapId')) {
            return { allowed: false, route, message: handler.message, reason: 'Zaapi destination selection must use the observed Wu request and a map ID listed in the live Subway.onCreate response.' };
        }
        if (operation === 'open_bank_dialog' && (sendSpec.prefix !== 'DC' || sendSpec.fields.dialogId !== 'dialogId')) {
            return { allowed: false, route, message: handler.message, reason: 'Bank dialog open must use the observed DC dialog ID field.' };
        }
        if (operation === 'reply_bank_dialog' && (sendSpec.prefix !== 'DR' ||
            sendSpec.fields.questionId !== 'questionId' || sendSpec.fields.replyId !== 'replyId')) {
            return { allowed: false, route, message: handler.message, reason: 'Bank dialog replies must use the current question ID and a reply ID listed in that live question.' };
        }
        if (['deposit_bank', 'withdraw_bank'].includes(operation) && (sendSpec.prefix !== 'EMO' || sendSpec.fields.sign !== 'sign' ||
            sendSpec.fields.uid !== 'uid' || sendSpec.fields.quantity !== 'quantity')) {
            return { allowed: false, route, message: handler.message, reason: 'Bank transfers must use the confirmed EMO sign, current item UID and quantity fields.' };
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

    function effectFieldAliases(templateId, effectId) {
        const configured = state.target.templateId === templateId
            ? state.target.effectAliases?.[effectId]
            : null;
        const aliases = configured ?? ITEM_EFFECT_FIELD_ALIASES[templateId]?.[effectId] ?? RETRO_EFFECT_FIELD_ALIASES[effectId] ?? [];
        return Array.isArray(aliases) ? aliases.map(normalizeEffectId).filter(Boolean) : [];
    }

    function resolveCurrentEffect(templateId, values, effectId) {
        const canonical = normalizeEffectId(effectId);
        if (canonical === null) return { value: 0, sourceEffectId: null, ambiguous: true, absent: true };
        if (Object.prototype.hasOwnProperty.call(values, canonical)) {
            return { value: values[canonical], sourceEffectId: canonical, ambiguous: false, absent: false };
        }
        for (const alias of effectFieldAliases(templateId, canonical)) {
            if (Object.prototype.hasOwnProperty.call(values, alias)) {
                return { value: values[alias], sourceEffectId: alias, semanticEffectId: canonical, ambiguous: false, absent: false };
            }
        }
        return { value: 0, sourceEffectId: null, ambiguous: false, absent: true };
    }

    function itemWeightModel(item) {
        const rawValues = parseCurrentStats(item?.stats || '');
        let knownWeight = 0;
        const unknownEffectIds = [];
        for (const [rawEffectId, value] of Object.entries(rawValues)) {
            if (value === 0) continue;
            const semanticEffectId = semanticEffectForRawField(item?.templateId, rawEffectId, rawValues);
            const weightPerPoint = state.target.effectWeightOverrides?.[semanticEffectId ?? rawEffectId] ??
                EFFECT_WEIGHT_PER_POINT[semanticEffectId ?? rawEffectId];
            if (!Number.isFinite(weightPerPoint)) {
                unknownEffectIds.push(`0x${rawEffectId}`);
                continue;
            }
            knownWeight += value * weightPerPoint;
        }
        return {
            itemLevel: safeInteger(item?.level) ?? (item?.templateId === state.target.templateId ? safeInteger(state.target.level) : null),
            knownWeight,
            totalWeight: unknownEffectIds.length ? null : knownWeight,
            coverage: unknownEffectIds.length ? 'partial' : 'complete',
            unknownEffectIds
        };
    }

    function semanticEffectForRawField(templateId, rawEffectId, rawValues) {
        const raw = normalizeEffectId(rawEffectId);
        if (raw === null) return null;
        for (const effect of targetTemplateEffects()) {
            const aliases = effectFieldAliases(templateId, effect.effectId);
            if (aliases.includes(raw) && !Object.prototype.hasOwnProperty.call(rawValues, effect.effectId)) return effect.effectId;
        }
        return raw;
    }

    function updateReliquatEstimate(beforeItem, afterItem, runeTemplateId, outcome) {
        const rune = RUNE_CATALOG[runeTemplateId];
        const runeWeight = state.target.runeWeightOverrides?.[runeTemplateId] ?? rune?.weight;
        const before = itemWeightModel(beforeItem), after = itemWeightModel(afterItem);
        if (!rune || !Number.isFinite(runeWeight) || before.coverage !== 'complete' || after.coverage !== 'complete' ||
            !['EC', 'SN', 'SC'].includes(outcome?.code)) {
            state.reliquatConfidence = 'partial';
            state.lastWeightSnapshot = { before, after, runeWeight: Number.isFinite(runeWeight) ? runeWeight : null, outcome: outcome?.code ?? null };
            return { delta: null, estimate: state.reliquatEstimate, confidence: state.reliquatConfidence };
        }
        let delta = 0;
        if (outcome?.code === 'SC') {
            state.lastWeightSnapshot = { before, after, runeWeight, outcome: 'SC', delta: 0, estimate: state.reliquatEstimate };
            if (state.reliquatConfidence === 'unverified') state.reliquatConfidence = 'estimated_same_exchange';
        } else {
            const netWeightRemoved = before.totalWeight - after.totalWeight;
            // SN already includes the landed rune in the after-item weight.
            // For EC, debit the attempted rune weight because it did not land.
            delta = netWeightRemoved - (outcome?.code === 'EC' ? runeWeight : 0);
            state.reliquatEstimate = Math.max(0, (state.reliquatEstimate || 0) + delta);
            state.reliquatConfidence = 'estimated_same_exchange';
        }
        state.lastWeightSnapshot = {
            before, after, runeWeight,
            outcome: outcome?.code ?? null, delta, estimate: state.reliquatEstimate
        };
        return { delta, estimate: state.reliquatEstimate, confidence: state.reliquatConfidence };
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
        const effects = parseCurrentStats(item.stats);
        const semanticEffects = {};
        for (const templateEffect of targetTemplateEffects()) {
            semanticEffects[templateEffect.effectId] = resolveCurrentEffect(item.templateId, effects, templateEffect.effectId);
        }
        return {
            uid: item.uid, templateId: item.templateId, stats: item.stats, effects, semanticEffects,
            weightModel: itemWeightModel(item)
        };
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
        const beforeValue = evidence.before.belt.semanticEffects?.[effectId]?.value ??
            resolveCurrentEffect(evidence.before.belt.templateId, beforeEffects, effectId).value;
        const afterValue = evidence.after.belt.semanticEffects?.[effectId]?.value ??
            resolveCurrentEffect(evidence.after.belt.templateId, afterEffects, effectId).value;
        const targetDelta = afterValue - beforeValue;
        const beforeSource = evidence.before.belt.semanticEffects?.[effectId]?.sourceEffectId ?? effectId;
        const afterSource = evidence.after.belt.semanticEffects?.[effectId]?.sourceEffectId ?? effectId;
        const targetFields = new Set([beforeSource, afterSource]);
        const collateralChanges = [...new Set([...Object.keys(beforeEffects), ...Object.keys(afterEffects)])]
            .filter(id => !targetFields.has(id) && (beforeEffects[id] ?? 0) !== (afterEffects[id] ?? 0))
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
            targetItemUids: state.inventory.items.filter(item => item.templateId === state.target.templateId).map(item => item.uid),
            runeQuantities: runeQuantities(),
            exchangeItems: Object.values(state.exchangeItems).map(item => ({ ...item })),
            inventoryRevision: state.inventory.revision
        };
    }

    function currentFusionSnapshotLocal() {
        let belt = selectedTargetItemLocal();
        if (!belt && !state.inventory.stale) {
            const stagedBelts = Object.values(state.exchangeItems)
                .filter(item => item.templateId === state.target.templateId && item.quantity === 1);
            if (stagedBelts.length === 1) {
                belt = state.inventory.items.find(item => item.uid === stagedBelts[0].uid &&
                    item.templateId === state.target.templateId && item.quantity > 0) || null;
                if (belt) {
                    state.selectedItemUid = belt.uid;
                    const candidates = state.inventory.items.filter(item => item.templateId === state.target.templateId && item.quantity > 0);
                    state.target.instanceIndex = candidates.findIndex(item => item.uid === belt.uid);
                }
            }
        }
        return {
            belt: snapshotBelt(belt),
            targetItemUids: state.inventory.items.filter(item => item.templateId === state.target.templateId).map(item => item.uid),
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

    async function waitForPendingAckWithLateRetries(operation, sentAt, timeoutMs, deadline = Number.MAX_SAFE_INTEGER) {
        let acknowledgement = await waitForPendingAck(operation, sentAt, Math.min(timeoutMs, Math.max(1, deadline - Date.now())));
        if (acknowledgement.result !== 'ack_timeout') return acknowledgement;
        for (const graceMs of LATE_ACK_RETRY_DELAYS_MS) {
            const remainingMs = deadline - Date.now();
            if (remainingMs <= 0) break;
            acknowledgement = await waitForPendingAck(operation, sentAt, Math.min(graceMs, remainingMs));
            if (acknowledgement.result !== 'ack_timeout') return acknowledgement;
            refreshInventory();
            refreshKamas();
            maybeFinishPending();
            const late = state.lastAcknowledgement;
            if (!state.pending && late?.operation === operation && late.acknowledgedAt >= sentAt) return clone(late);
        }
        return acknowledgement;
    }

    function delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    async function waitForMarketMapReady(mapId, deadline = Number.MAX_SAFE_INTEGER) {
        const before = await Map.status();
        const beforeMapId = safeInteger(before?.worldState?.currentMapId);
        if (beforeMapId !== mapId) {
            return { error: 'market_map_unconfirmed', reason: `Expected market map ${mapId}, currently on ${beforeMapId ?? 'unknown'}.` };
        }
        const mapLoadedAt = safeInteger(before?.worldState?.mapLoadedAt);
        const elapsedSinceLoad = mapLoadedAt === null ? 0 : Math.max(0, Date.now() - mapLoadedAt);
        const waitMs = Math.max(0, MARKET_MAP_RENDER_SETTLE_MS - elapsedSinceLoad);
        if (Date.now() + waitMs >= deadline) return { error: 'total_timeout', reason: 'The market-map render wait would exceed the bounded purchase runtime.' };
        if (waitMs > 0) await delay(waitMs);
        const after = await Map.status();
        const afterMapId = safeInteger(after?.worldState?.currentMapId);
        if (afterMapId !== mapId) {
            return { error: 'market_map_unconfirmed', reason: `Market map changed to ${afterMapId ?? 'unknown'} before the NPC request.` };
        }
        return { mapId, waitMs };
    }

    async function moveToFirstReachableCell(mapId, candidates, options = {}) {
        const cells = [...new Set((candidates || []).map(candidate =>
            safeInteger(typeof candidate === 'object' ? candidate.cellId : candidate))
            .filter(Number.isSafeInteger))];
        const timeoutMs = safeInteger(options.timeoutMs ?? 20000) ?? 20000;
        const deadline = safeInteger(options.deadline) ?? (Date.now() + Math.min(180000, timeoutMs * 4));
        const failures = [];
        for (const target of cells) {
            const remainingMs = deadline - Date.now();
            if (remainingMs < 1000) break;
            let before;
            try { before = await Map.status(); }
            catch (error) {
                failures.push({ target, reason: String(error?.message || error) });
                continue;
            }
            const beforeMapId = safeInteger(before?.worldState?.currentMapId);
            const beforePosition = before?.worldState?.connectionPosition;
            if (beforeMapId !== mapId || !beforePosition || beforePosition.stale === true ||
                safeInteger(beforePosition.mapId) !== mapId || safeInteger(beforePosition.cellId) === null) {
                return { error: `Cannot safely retry approach-cell movement: expected fresh position on map ${mapId}.`, failures };
            }
            if (safeInteger(beforePosition.cellId) === target) {
                return { target, movement: { phase: 'completed', result: { status: 'already_at_target', mapId, cellId: target } }, attempts: failures.length };
            }
            let movement;
            try {
                movement = await Map.move({
                    target, mapId, ...(Array.isArray(options.blocked) ? { blocked: options.blocked } : {}),
                    timeoutMs: Math.min(timeoutMs, remainingMs),
                    totalTimeoutMs: Math.min(remainingMs, Math.max(1000, timeoutMs * 4))
                });
            } catch (error) {
                failures.push({ target, reason: String(error?.message || error) });
                pushHistory({ event: 'fm_approach_move_retry', mapId, target, attempt: failures.length, reason: String(error?.message || error) });
                continue;
            }
            let after;
            try { after = await Map.status(); }
            catch (error) {
                failures.push({ target, reason: `Could not verify arrival: ${String(error?.message || error)}`, movement });
                continue;
            }
            const afterMapId = safeInteger(after?.worldState?.currentMapId);
            const afterPosition = after?.worldState?.connectionPosition;
            if (afterMapId !== mapId) {
                return { error: `The approach move left map ${mapId} and arrived on map ${afterMapId ?? 'unknown'}.`, target, movement, failures };
            }
            if (afterPosition && afterPosition.stale !== true && safeInteger(afterPosition.mapId) === mapId &&
                safeInteger(afterPosition.cellId) === target) return { target, movement, attempts: failures.length + 1, failures };
            failures.push({ target, reason: 'The requested approach-cell arrival was not freshly confirmed.', movement });
            pushHistory({ event: 'fm_approach_arrival_retry', mapId, target, attempt: failures.length });
        }
        const details = failures.map(failure => `${failure.target}: ${failure.reason}`).join('; ');
        return { error: `No requested approach cell could be reached and freshly confirmed on map ${mapId}${details ? ` (${details})` : ''}.`, failures };
    }

    function scheduleRuneFuseWindow(uid, templateId, quantity, acknowledgedAt) {
        if (!RUNE_CATALOG[templateId]) return;
        const delayMs = RUNE_FUSE_DELAY_MIN_MS + Math.floor(Math.random() * (RUNE_FUSE_DELAY_MAX_MS - RUNE_FUSE_DELAY_MIN_MS + 1));
        state.runeFuseWindow = { uid, templateId, quantity, acknowledgedAt, delayMs, notBefore: acknowledgedAt + delayMs };
        state.lastRuneFuseDelayMs = null;
    }

    function optimizeTo90(request = {}) {
        if (request.maxAttempts !== undefined) {
            return Promise.resolve(invalid('optimize_to_90', 'The persistent strategy is time-bounded, not attempt-bounded; omit maxAttempts.'));
        }
        return startStrategy({ ...request, targetPercentOfMax: request.targetPercentOfMax ?? 90 });
    }

    function optimizeToMax(request = {}) {
        if (request.maxAttempts !== undefined) {
            return Promise.resolve(invalid('optimize_to_max', 'The persistent strategy is time-bounded, not attempt-bounded; omit maxAttempts.'));
        }
        return startStrategy({ ...request, targetPercentOfMax: request.targetPercentOfMax ?? DEFAULT_TARGET_PERCENT_OF_MAX });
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
        if (!state.sessionBudget?.active) return Promise.resolve(commandResult('start_strategy', 'budget_required', { reason: 'Start a session cash cap before running the long strategy.' }));
        if (request.maxAttempts !== undefined) {
            return Promise.resolve(invalid('start_strategy', 'The persistent strategy is time-bounded, not attempt-bounded; omit maxAttempts.'));
        }

        const effectPriorities = normalizeEffectPriorities(request.effectPriorities);
        if (effectPriorities === null) return Promise.resolve(invalid('start_strategy', 'effectPriorities must map effect IDs to positive finite numbers.'));
        if (request.effectPriorities !== undefined) state.target.effectPriorities = effectPriorities;
        const training = trainingSessionId(request.trainingSessionId);
        if (training.error) return Promise.resolve(invalid('start_strategy', training.error));
        const patternScope = request.patternScope ?? 'profession';
        if (!['profession', 'item'].includes(patternScope)) return Promise.resolve(invalid('start_strategy', 'patternScope must be profession or item.'));
        const targetPercentOfMax = safeInteger(request.targetPercentOfMax ?? state.target.targetPercentOfMax ?? DEFAULT_TARGET_PERCENT_OF_MAX);
        const totalTimeoutMs = safeInteger(request.totalTimeoutMs ?? 600000);
        if (targetPercentOfMax === null || targetPercentOfMax < 90 || targetPercentOfMax > 100) {
            return Promise.resolve(invalid('start_strategy', 'targetPercentOfMax must be an integer from 90 through 100.'));
        }
        if (totalTimeoutMs === null || totalTimeoutMs < 60000 || totalTimeoutMs > 600000) {
            return Promise.resolve(invalid('start_strategy', 'totalTimeoutMs must be between 60000 and 600000 ms (10 minutes maximum).'));
        }
        const itemUpBudgetLimit = resolveItemUpBudgetLimit(state.target.templateId, request.maxItemUpBudgetKamas);
        if (itemUpBudgetLimit.error) return Promise.resolve(invalid('start_strategy', itemUpBudgetLimit.error));
        const targetUid = selectedTargetItem()?.uid ?? null;
        const itemBudgetId = resolveItemUpBudgetId(request.itemBudgetId, state.target.templateId, targetUid);
        if (itemBudgetId?.error) return Promise.resolve(invalid('start_strategy', itemBudgetId.error));

        state.target.targetPercentOfMax = targetPercentOfMax;
        state.target.patternScope = patternScope;
        const startedAt = Date.now();
        const runId = `retro-fm-${state.target.templateId}-${targetUid ?? 'unselected'}-${startedAt}`;
        optimizationRunning = true;
        state.lastStrategyResult = null;
        const strategyOptions = {
            ...request, targetPercentOfMax, totalTimeoutMs,
            runId, trainingSessionId: training.value, patternScope,
            itemBudgetId, maxItemUpBudgetKamas: itemUpBudgetLimit.maxItemUpBudgetKamas
        };
        state.lastOptimization = {
            operation: 'optimize_to_max', status: 'running', targetPercentOfMax,
            startedAt, attempts: [], restocks: [], bankWithdrawals: [], stockChecks: [], targetTemplateId: state.target.templateId,
            strategyTimeoutMs: totalTimeoutMs, runId, trainingSessionId: training.value,
            patternScope, itemBudgetId, maxItemUpBudgetKamas: itemUpBudgetLimit.maxItemUpBudgetKamas
        };
        strategyCompletionPromise = Promise.resolve()
            .then(() => runStrategyLoop(strategyOptions))
            .then(result => { state.lastStrategyResult = clone(result); return result; })
            .catch(error => {
                const reason = String(error?.message || error);
                const finishedAt = Date.now();
                persistStrategyRun(state.lastOptimization || { runId, startedAt, targetTemplateId: state.target.templateId, attempts: [] },
                    'strategy_error', reason);
                state.lastStrategyResult = commandResult('start_strategy', 'strategy_error', { reason, startedAt, finishedAt });
                return state.lastStrategyResult;
            })
            .then(result => { optimizationRunning = false; return result; });
        return Promise.resolve(commandResult('start_strategy', 'strategy_started', {
            startedAt, deadline: startedAt + totalTimeoutMs, timeoutMs: totalTimeoutMs,
            targetPercentOfMax, targetTemplateId: state.target.templateId,
            targetUid, runId, trainingSessionId: training.value, patternScope,
            itemBudgetId, maxItemUpBudgetKamas: itemUpBudgetLimit.maxItemUpBudgetKamas,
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
                completedRestocks: progress.restocks?.length || 0,
                bankWithdrawals: progress.bankWithdrawals?.length || 0,
                stockChecks: progress.stockChecks?.length || 0,
                retryCycles: progress.retryCycles || 0,
                lastRetryCycle: clone(progress.lastRetryCycle || null),
                runId: progress.runId ?? null,
                trainingSessionId: progress.trainingSessionId ?? null,
                itemBudgetId: progress.itemBudgetId ?? null,
                maxItemUpBudgetKamas: progress.maxItemUpBudgetKamas ?? null,
                itemUpBudget: clone(progress.itemUpBudget ?? null),
                availableConfirmedPatterns: progress.availableConfirmedPatterns || 0,
                currentTargetUid: progress.currentTargetUid ?? progress.initialTargetUid ?? selectedTargetItem()?.uid ?? null,
                status: progress.status || 'running'
            });
        }
        if (state.lastStrategyResult) return commandResult('strategy_result', 'completed', { result: clone(state.lastStrategyResult) });
        return commandResult('strategy_result', 'not_started', { reason: 'No long-running FM strategy result is available in this controller session.' });
    }

    async function runStrategyLoop(request = {}) {
        const operation = 'optimize_to_max';
        const targetPercentOfMax = safeInteger(request.targetPercentOfMax ?? DEFAULT_TARGET_PERCENT_OF_MAX);
        const ackTimeoutMs = safeInteger(request.ackTimeoutMs ?? 10000);
        const totalTimeoutMs = safeInteger(request.totalTimeoutMs ?? 600000);
        const settleDelayMs = safeInteger(request.settleDelayMs ?? 500);
        if (targetPercentOfMax === null || targetPercentOfMax < 90 || targetPercentOfMax > 100) {
            return invalid(operation, 'targetPercentOfMax must be an integer from 90 through 100.');
        }
        if (ackTimeoutMs === null || ackTimeoutMs < 1000 || ackTimeoutMs > 30000) return invalid(operation, 'ackTimeoutMs must be between 1000 and 30000.');
        if (totalTimeoutMs === null || totalTimeoutMs < 60000 || totalTimeoutMs > 600000) return invalid(operation, 'totalTimeoutMs must be between 60000 and 600000 ms (10 minutes maximum).');
        if (settleDelayMs === null || settleDelayMs < 0 || settleDelayMs > 3000) return invalid(operation, 'settleDelayMs must be between 0 and 3000.');

        refreshInventory();
        state.target.targetPercentOfMax = targetPercentOfMax;
        const startedAt = Date.now();
        const deadline = startedAt + totalTimeoutMs;
        const progress = {
            operation, status: 'running', targetPercentOfMax,
            startedAt, attempts: [], restocks: [], bankWithdrawals: [], stockChecks: [], targetTemplateId: state.target.templateId,
            runId: request.runId || `retro-fm-${state.target.templateId}-${startedAt}`,
            trainingSessionId: request.trainingSessionId ?? null,
            patternStoreVersion: strategyPatternStore.version,
            patternScope: request.patternScope ?? 'profession',
            availableConfirmedPatterns: Object.values(strategyPatternStore.patterns).filter(patternIsConfirmed).length,
            startingKamas: state.sessionBudget?.startingKamas ?? state.kamas,
            startingRuneQuantities: runeQuantities(),
            itemBudgetId: request.itemBudgetId ?? null,
            maxItemUpBudgetKamas: safeInteger(request.maxItemUpBudgetKamas) ?? itemUpBudgetDefaultKamas(state.target.templateId),
            itemUpBudget: null,
            excludedRunes: {}, noProgressCounts: {}, retryCycles: 0, lastRetryCycle: null
        };
        let itemUpBudget = null;
        state.lastOptimization = clone(progress);

        function finish(status, reason, plan) {
            if (itemUpBudget?.ledger) {
                itemUpBudget.ledger.lastRunStatus = status;
                itemUpBudget.ledger.lastRunReason = reason;
                itemUpBudget.ledger.updatedAt = Date.now();
                PersistentCache.set(itemUpBudget.key, itemUpBudget.ledger);
                progress.itemUpBudget = itemUpBudgetView(itemUpBudget.ledger);
                state.itemUpBudget = clone(progress.itemUpBudget);
            }
            if (!plan) plan = planResult({
                excludedRunes: status === 'stagnant_effect' ? progress.excludedRunes : {},
                patternScope: progress.patternScope
            });
            const result = { ...clone(progress), status, reason, finishedAt: Date.now(), finalPlan: clone(plan) };
            persistStrategyRun(result, status, reason, plan);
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
            const acknowledgement = await waitForPendingAckWithLateRetries(operation, pendingSentAt, ackTimeoutMs, deadline);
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
            if (progress.attempts.length > 0) return finish('blocked', 'The selected target-item UID is no longer current; the replacement could not be selected unambiguously.');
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
        const initialTargetItem = selectedTargetItem();
        progress.initialTargetStats = initialTargetItem?.stats ?? null;
        progress.initialTargetName = initialTargetItem?.name ?? state.target.name;
        itemUpBudget = beginItemUpBudget({
            templateId: progress.targetTemplateId,
            itemBudgetId: request.itemBudgetId || normalizeItemUpBudgetId(undefined, progress.targetTemplateId, initialTargetItem?.uid),
            initialUid: initialTargetItem?.uid,
            initialItem: initialTargetItem,
            maxItemUpBudgetKamas: progress.maxItemUpBudgetKamas,
            runId: progress.runId
        });
        if (itemUpBudget.error) return finish('item_up_budget_identity_mismatch', itemUpBudget.error);
        progress.itemBudgetId = itemUpBudget.ledger.itemBudgetId;
        progress.maxItemUpBudgetKamas = itemUpBudget.ledger.maxItemUpBudgetKamas;
        progress.itemUpBudget = itemUpBudgetView(itemUpBudget.ledger);
        state.itemUpBudget = clone(progress.itemUpBudget);
        progress.weightProfileVersion = STRATEGY_WEIGHT_PROFILE_VERSION;
        progress.mappingVersion = getMappingInfo()?.protocolStatus?.mappingVersion ?? null;
        persistStrategyRun(progress, 'running');
        state.lastOptimization = clone(progress);

        for (; ;) {
            if (Date.now() >= deadline) return finish('strategy_timeout', 'The persistent strategy reached its configured time limit.');
            if (state.inventory.stale) return finish('blocked', 'Inventory became stale; stopped before issuing another game action.');
            if (state.pending) return finish('blocked', `A ${state.pending.operation} operation is already awaiting server confirmation.`);

            const currentPlan = planResult({ excludedRunes: progress.excludedRunes, patternScope: progress.patternScope });
            if (currentPlan.status === 'blocked' || currentPlan.status === 'needs_item_selection') {
                return finish(currentPlan.status, currentPlan.reason || currentPlan.nextAction);
            }
            const belowTarget = (currentPlan.effects || []).filter(effect => effect.status === 'below_target');
            const nextAction = currentPlan.nextAction;
            if ((currentPlan.unresolvedEffectIds || []).length) return finish('partial', 'The selected template has effects without confirmed Retro rune mappings.', currentPlan);
            if (!belowTarget.length) {
                if ((currentPlan.weightBlockers || []).length) {
                    return finish('weight_profile_incomplete', 'At least one remaining effect lacks a confirmed weight entry; no weight-blind rune write was issued.', currentPlan);
                }
                if ((currentPlan.stagnantEffects || []).length) {
                    const retryEffectIds = currentPlan.stagnantEffects
                        .map(effectId => normalizeEffectId(effectId)).filter(Boolean);
                    if (!retryEffectIds.length) {
                        return finish('stagnant_effect', 'The remaining temporarily deferred effects could not be identified for a safe retry.', currentPlan);
                    }
                    const deferredRuneTemplateIds = [...new Set(retryEffectIds.flatMap(effectId =>
                        (progress.excludedRunes[effectId] || []).map(safeInteger).filter(Number.isSafeInteger)))];
                    for (const effectId of retryEffectIds) {
                        delete progress.excludedRunes[effectId];
                        for (const key of Object.keys(progress.noProgressCounts)) {
                            if (key.startsWith(`${effectId}:`)) delete progress.noProgressCounts[key];
                        }
                    }
                    progress.retryCycles += 1;
                    progress.lastRetryCycle = {
                        index: progress.retryCycles,
                        at: Date.now(),
                        effectIds: retryEffectIds.map(effectId => `0x${effectId}`),
                        deferredRuneTemplateIds,
                        reason: 'Revisit every legal rune tier after its temporary no-progress deferral; current item state may still change.'
                    };
                    state.lastOptimization = { ...clone(progress), status: 'running', updatedAt: Date.now() };
                    persistStrategyRun(progress, 'running');
                    continue;
                }
                if ((currentPlan.effects || []).some(effect => effect.status === 'no_legal_increment')) {
                    return finish('no_legal_rune', 'No verified rune increment can improve one or more remaining effects without exceeding their natural maxima.', currentPlan);
                }
                return finish('target_reached', `All confirmed target-item effects meet the ${targetPercentOfMax}% catalog-maximum target.`, currentPlan);
            }
            if (!['put_rune', 'buy_runes'].includes(nextAction?.command)) {
                if (nextAction?.command === 'weight_profile') return finish('weight_profile_incomplete', nextAction.reason, currentPlan);
                if (nextAction?.command === 'review_stagnation') return finish('stagnant_effect', nextAction.reason, currentPlan);
                return finish('no_legal_rune', 'The current plan has below-target effects but no authorized rune action.', currentPlan);
            }

            let targetItem = selectedTargetItem();
            if (!targetItem) return finish('blocked', 'No current inventory target-item UID is selected.');
            const exchangeValues = Object.values(state.exchangeItems);
            const targetItemsInExchange = exchangeValues.filter(item => item.templateId === state.target.templateId);
            const otherTargetItemsInExchange = exchangeValues.filter(item => item.templateId !== state.target.templateId && !RUNE_CATALOG[item.templateId]);
            if (otherTargetItemsInExchange.length) return finish('blocked', 'The exchange contains another non-rune item; stopped to avoid fusing unintended items.');
            if (targetItemsInExchange.some(item => item.uid !== targetItem.uid || item.quantity !== 1) || targetItemsInExchange.length > 1) {
                return finish('blocked', 'The exchange contains a different or duplicate target-item UID; stopped rather than risk using a stale item.');
            }

            const runeTemplateId = safeInteger(nextAction.templateId);
            if (runeTemplateId === null || !RUNE_CATALOG[runeTemplateId]) return finish('blocked', 'The selected plan did not identify a verified rune template.');
            const runePriceQuote = lastBoughtRunePrice(runeTemplateId);
            const itemUpCostBefore = itemUpBudget.ledger.spentRuneCostKamas;
            const projectedHistoricalCost = itemUpCostBefore + runePriceQuote.unitPriceKamas;
            const projectedCurrentPriceCost = itemUpBudgetPriceValuation(itemUpBudget.ledger, runeTemplateId).totalKamas;
            const projectedItemUpCost = Math.max(projectedHistoricalCost, projectedCurrentPriceCost);
            if (projectedItemUpCost > itemUpBudget.ledger.maxItemUpBudgetKamas) {
                return finish('item_up_budget_exhausted',
                    `The next ${RUNE_CATALOG[runeTemplateId].name} fusion is valued at ${runePriceQuote.unitPriceKamas} Kamas (${runePriceQuote.source}); it would raise this item's consumed-rune cost to ${projectedItemUpCost}, above its ${itemUpBudget.ledger.maxItemUpBudgetKamas}-Kamas limit.`,
                    currentPlan);
            }
            const plannedEffect = (currentPlan.effects || []).find(effect =>
                normalizeEffectId(effect.effectId) === RUNE_CATALOG[runeTemplateId].effectId);
            const plannedChoice = plannedEffect?.runeChoices?.find(choice => safeInteger(choice.templateId) === runeTemplateId);
            const estimatedUnitsNeeded = Math.max(1, safeInteger(plannedChoice?.estimatedUnitsNeeded) ?? 1);
            const stockUpTarget = strategyStockUpTarget(estimatedUnitsNeeded);
            let runesInExchange = Object.values(state.exchangeItems).filter(item => RUNE_CATALOG[item.templateId]);
            if (runesInExchange.some(item => item.templateId !== runeTemplateId || item.quantity !== 1) || runesInExchange.length > 1) {
                return finish('blocked', 'The exchange contains a different or duplicate rune; stopped rather than fuse an unintended rune.');
            }
            const runeInventoryQuantity = itemsForTemplate(runeTemplateId)
                .reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0);
            const runeExchangeQuantity = runesInExchange
                .filter(item => item.templateId === runeTemplateId)
                .reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0);
            const runeStockAvailable = runeInventoryQuantity + runeExchangeQuantity;
            const stockStatus = runeStockAvailable === 0 ? 'out_of_stock' :
                runeStockAvailable < stockUpTarget ? 'low_stock' : 'sufficient';
            if (stockStatus !== 'sufficient') {
                const stockUpQuantity = Math.max(1, stockUpTarget - runeStockAvailable);
                const interactiveElementId = safeInteger(request.interactiveElementId) ??
                    safeInteger(state.lastSmithmagicTool?.interactiveElementId);
                const interactiveCellId = safeInteger(request.interactiveCellId) ??
                    safeInteger(state.lastSmithmagicTool?.interactiveCellId);
                if (interactiveElementId === null || interactiveCellId === null) {
                    return finish('restock_blocked', `Rune ${RUNE_CATALOG[runeTemplateId].name} is ${stockStatus}, but the current smithmagic interactive route is not available.`, currentPlan);
                }
                const stockRequestsByTemplate = Object.create(null);
                for (const effect of belowTarget) {
                    // Stock every currently legal, understocked tier for each
                    // unfinished effect. A later fusion can change the weight
                    // ranking, so buying only effect.nextRune can force another
                    // market trip even when alternatives were already known.
                    const understockedChoices = (effect.runeChoices || []).filter(choice =>
                        ['low_stock', 'out_of_stock'].includes(choice.stockStatus));
                    for (const rune of understockedChoices) {
                        const templateId = safeInteger(rune.templateId);
                        const targetQuantity = safeInteger(rune.stockUpTarget);
                        if (templateId === null || !RUNE_CATALOG[templateId] || targetQuantity === null) continue;
                        const held = itemsForTemplate(templateId).reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0);
                        const staged = Object.values(state.exchangeItems).filter(item => item.templateId === templateId)
                            .reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0);
                        const quantity = Math.max(0, targetQuantity - held - staged);
                        if (quantity === 0) continue;
                        const entry = stockRequestsByTemplate[String(templateId)] || {
                            type: templateId, quantity: 0,
                            maxUnitPrice: safeInteger(request.maxRuneUnitPrice) ?? (MARKET_UNIT_PRICE_CAPS[templateId] ?? MAX_RUNE_UNIT_PRICE),
                            effectIds: [], stockUpTarget: 0, estimatedUnitsNeeded: 0,
                            runeName: RUNE_CATALOG[templateId].name
                        };
                        entry.quantity = Math.max(entry.quantity, quantity);
                        entry.stockUpTarget = Math.max(entry.stockUpTarget, targetQuantity);
                        entry.estimatedUnitsNeeded = Math.max(entry.estimatedUnitsNeeded, safeInteger(rune.estimatedUnitsNeeded) ?? 0);
                        if (!entry.effectIds.includes(effect.effectId)) entry.effectIds.push(effect.effectId);
                        stockRequestsByTemplate[String(templateId)] = entry;
                    }
                }
                if (!stockRequestsByTemplate[String(runeTemplateId)]) {
                    const held = itemsForTemplate(runeTemplateId).reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0);
                    const staged = Object.values(state.exchangeItems).filter(item => item.templateId === runeTemplateId)
                        .reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0);
                    stockRequestsByTemplate[String(runeTemplateId)] = {
                        type: runeTemplateId, quantity: Math.max(1, stockUpTarget - held - staged),
                        maxUnitPrice: safeInteger(request.maxRuneUnitPrice) ?? (MARKET_UNIT_PRICE_CAPS[runeTemplateId] ?? MAX_RUNE_UNIT_PRICE),
                        effectIds: [nextAction.effectId], stockUpTarget, estimatedUnitsNeeded,
                        runeName: RUNE_CATALOG[runeTemplateId].name
                    };
                }
                const stockRequests = Object.values(stockRequestsByTemplate);
                if (stockRequests.some(entry => entry.quantity > MAX_BUY_RUNES_BATCH_PER_TEMPLATE)) {
                    return finish('restock_blocked', `The grouped stock-up exceeds ${MAX_BUY_RUNES_BATCH_PER_TEMPLATE} runes for one template; no market trip was started.`, currentPlan);
                }
                const stockChecks = stockRequests.map(entry => {
                    const held = itemsForTemplate(entry.type).reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0);
                    const staged = Object.values(state.exchangeItems).filter(item => item.templateId === entry.type)
                        .reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0);
                    return {
                        templateId: entry.type, name: entry.runeName,
                        status: held + staged === 0 ? 'out_of_stock' : 'low_stock',
                        inventoryQuantity: held, exchangeQuantity: staged,
                        estimatedUnitsNeeded: entry.estimatedUnitsNeeded,
                        necessaryQuantityWithReserve: entry.estimatedUnitsNeeded + STRATEGY_RESTOCK_RESERVE_UNITS,
                        stockUpTarget: entry.stockUpTarget, purchaseQuantity: entry.quantity,
                        effectIds: entry.effectIds
                    };
                });
                progress.stockChecks.push(...stockChecks);
                state.lastOptimization = { ...clone(progress), status: 'running', updatedAt: Date.now() };
                persistStrategyRun(progress, 'running');
                const remainingMs = deadline - Date.now();
                if (remainingMs < 5000) return finish('strategy_timeout', 'The strategy deadline is too close to safely restock and reopen smithmagic.', currentPlan);
                buyRunesRunning = true;
                let restock, bankRestock;
                try {
                    const requestedBankRunes = stockRequests.map(entry => ({ type: entry.type, quantity: entry.quantity }));
                    const cachedBankHasRequestedRunes = state.bankInventoryKnown && requestedBankRunes.some(entry =>
                        state.bankItems.some(item => item.templateId === entry.type && (safeInteger(item.quantity) ?? 0) > 0));
                    if (state.bankInventoryKnown && !cachedBankHasRequestedRunes) {
                        bankRestock = {
                            controller: 'retro-smithmagic', operation: 'withdraw_runes_from_bank', status: 'partial',
                            requests: clone(requestedBankRunes), depositRequests: [], deposits: [], withdrawals: [],
                            remainingRequests: clone(requestedBankRunes), cachedSnapshotReused: true,
                            bankSnapshot: {
                                revision: state.bankRevision,
                                observedAt: state.bankInventoryObservedAt,
                                itemCount: state.bankItems.length
                            },
                            reason: 'Skipped a repeat bank trip: the complete same-context bank snapshot contains none of the requested rune templates.'
                        };
                    } else {
                        const preparedTemplates = Array.isArray(state.trainingBatch?.preparation?.targets)
                            ? state.trainingBatch.preparation.targets.map(row => safeInteger(row.templateId)).filter(Number.isSafeInteger)
                            : [];
                        bankRestock = await runWithdrawRunesFromBank(requestedBankRunes, {
                        smithmagicMapId: state.smithMagicMapId ?? currentMapIdFromCache(),
                        interactiveCellId, interactiveElementId,
                        depositUnnecessaryRunesForCapacity: true, allowPartialForPods: true,
                        protectedTemplateIds: [...new Set([...requestedBankRunes.map(entry => entry.type), ...preparedTemplates])],
                        reopenSmithmagic: false,
                        // Return to the confirmed workshop map before deciding
                        // whether a market trip is needed. If the bank satisfies
                        // the request, reopening at the market's stale cell would
                        // incorrectly target the workshop interactive on map 8757.
                        returnToMarketMap: false,
                        ...(request.maxPods === undefined ? {} : { maxPods: request.maxPods }),
                        ...(request.bankDialogReplyId === undefined ? {} : { bankDialogReplyId: request.bankDialogReplyId }),
                        totalTimeoutMs: Math.min(180000, remainingMs), ackTimeoutMs, mapTimeoutMs: 20000, settleDelayMs
                        }, true);
                    }
                    progress.bankWithdrawals.push(clone(bankRestock));
                    persistStrategyRun(progress, 'running');
                    if (!['completed', 'partial'].includes(bankRestock.status)) {
                        return finish('restock_blocked', `Could not safely retrieve banked runes: ${bankRestock.reason || bankRestock.status}.`, currentPlan);
                    }
                    refreshInventory();
                    const marketRequests = stockRequests.map(entry => {
                        const held = itemsForTemplate(entry.type).reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0);
                        const staged = Object.values(state.exchangeItems).filter(item => item.templateId === entry.type)
                            .reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0);
                        const banked = state.bankInventoryKnown ? state.bankItems.filter(item => item.templateId === entry.type)
                            .reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0) : 0;
                        return { ...entry, quantity: Math.max(0, entry.stockUpTarget - held - staged - banked) };
                    }).filter(entry => entry.quantity > 0);
                    if (marketRequests.length) {
                        const smithmagicMapId = safeInteger(state.smithMagicMapId ?? currentMapIdFromCache());
                        restock = await runBuyRunesBatch(marketRequests.map(({ type, quantity, maxUnitPrice }) => ({ type, quantity, maxUnitPrice })), {
                            smithmagicMapId,
                            marketMapId: safeInteger(request.marketMapId) ?? safeInteger(state.marketRoute?.marketMapId) ?? ALLISTERIA_BANK_ROUTE.marketMapId,
                            exitCell: safeInteger(request.exitCell) ?? safeInteger(state.marketRoute?.exitCell),
                            returnDirection: request.returnDirection ?? state.marketRoute?.returnDirection,
                            returnExitCell: safeInteger(request.returnExitCell) ?? safeInteger(state.marketRoute?.returnExitCell) ?? ALLISTERIA_BANK_ROUTE.smithmagicReturnCell,
                            ...(request.maxPods === undefined ? {} : { maxPods: request.maxPods }),
                            interactiveCellId, interactiveElementId,
                            totalTimeoutMs: Math.min(50000, remainingMs), ackTimeoutMs, settleDelayMs
                        });
                    } else {
                        restock = {
                            status: 'completed', requests: [], purchasedQuantity: 0,
                            bankWithdrawal: clone(bankRestock), marketVisit: marketVisitView(),
                            reason: 'All understocked legal rune scenarios were satisfied from carried and banked stock.'
                        };
                    }
                } catch (error) {
                    buyRunesRunning = false;
                    return finish('restock_blocked', `Automatic stock-up failed for ${RUNE_CATALOG[runeTemplateId].name}: ${String(error?.message || error)}.`, currentPlan);
                } finally {
                    buyRunesRunning = false;
                }
                progress.restocks.push(clone(restock));
                state.lastOptimization = { ...clone(progress), status: 'running', updatedAt: Date.now() };
                persistStrategyRun(progress, 'running');
                if (restock.status === 'price_cap_exceeded' || restock.status === 'budget_exhausted') {
                    return finish(restock.status, restock.reason || `Could not stock ${RUNE_CATALOG[runeTemplateId].name}.`, currentPlan);
                }
                if (restock.status !== 'completed') {
                    return finish('restock_blocked', `Could not stock ${RUNE_CATALOG[runeTemplateId].name}: ${restock.reason || restock.status}.`, currentPlan);
                }
                refreshInventory();
                const insufficientStock = stockRequests.map(entry => {
                    const stockedQuantity = itemsForTemplate(entry.type)
                        .reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0);
                    const stagedQuantity = Object.values(state.exchangeItems).filter(item => item.templateId === entry.type)
                        .reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0);
                    const bankQuantity = state.bankInventoryKnown ? state.bankItems.filter(item => item.templateId === entry.type)
                        .reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0) : 0;
                    return { ...entry, stockedQuantity, stagedQuantity, bankQuantity };
                }).filter(entry => entry.stockedQuantity + entry.stagedQuantity + entry.bankQuantity < entry.stockUpTarget);
                if (insufficientStock.length) {
                    const missing = insufficientStock.map(entry => `${entry.runeName}: ${entry.stockedQuantity}/${entry.stockUpTarget}`).join(', ');
                    return finish('restock_incomplete', `The market batch was acknowledged, but live inventory is below its planned stock targets (${missing}).`, currentPlan);
                }
                if (!state.exchangeOpen) {
                    const opened = await openItemStep({
                        interactiveElementId, ackTimeoutMs,
                        totalTimeoutMs: Math.min(55000, Math.max(1000, deadline - Date.now())), settleDelayMs
                    }, targetItem, 'open_item');
                    if (!['open_confirmed', 'already_open'].includes(opened.status) || !state.exchangeOpen) {
                        return finish('restock_blocked', `Stock-up completed, but reopening smithmagic was not confirmed: ${opened.reason || opened.status || 'exchange_not_open'}.`);
                    }
                }
                if (!selectedTargetItem()) return finish('blocked', 'The selected target-item UID is no longer current after stock-up and map return.');
                continue;
            }

            if (!state.exchangeItems[String(targetItem.uid)]) {
                const putItem = await sendAndWait('put_item', { quantity: 1 }, {
                    sign: '+', uid: targetItem.uid, templateId: targetItem.templateId, quantity: 1
                });
                if (putItem.error) return finish(putItem.error, `Putting item UID ${targetItem.uid} was not confirmed: ${putItem.acknowledgement?.result || putItem.result?.reason || putItem.error}.`);
                if (state.exchangeItems[String(targetItem.uid)]?.templateId !== state.target.templateId) {
                    return finish('blocked', `Server acknowledged the target-item movement but UID ${targetItem.uid} is not confirmed in the exchange.`);
                }
            }

            runesInExchange = Object.values(state.exchangeItems).filter(item => RUNE_CATALOG[item.templateId]);
            if (runesInExchange.some(item => item.templateId !== runeTemplateId || item.quantity !== 1) || runesInExchange.length > 1) {
                return finish('blocked', 'The exchange contains a different or duplicate rune; stopped rather than fuse an unintended rune.');
            }
            if (!runesInExchange.length) {
                const rune = itemsForTemplate(runeTemplateId).find(item => item.quantity > 0);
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
            const revisionBeforeFuse = state.inventory.revision;
            const plannedEffectId = normalizeEffectId(nextAction.effectId);
            const plannedEffectBefore = currentPlan.effects.find(effect => normalizeEffectId(effect.effectId) === plannedEffectId);
            const fuse = await sendAndWait('fuse_once', { count: 1 });
            if (fuse.error) return finish(fuse.error, `Fuse for item UID ${beforeUid} did not complete with server confirmation: ${fuse.acknowledgement?.result || fuse.result?.reason || fuse.result?.blocker?.reason || fuse.error}.`, {
                fuseFailure: clone(fuse.result), acknowledgement: clone(fuse.acknowledgement),
                exchangeOpen: state.exchangeOpen, pending: clone(state.pending),
                runeFuseWindow: state.runeFuseWindow ? clone(state.runeFuseWindow) : null
            });
            recordItemUpFusion(itemUpBudget.ledger, runeTemplateId, null, runePriceQuote);
            PersistentCache.set(itemUpBudget.key, itemUpBudget.ledger);
            progress.itemUpBudget = itemUpBudgetView(itemUpBudget.ledger);
            state.itemUpBudget = clone(progress.itemUpBudget);
            refreshInventory();
            const replacement = state.lastUidReplacement;
            const replacementItem = replacement && state.inventory.items.find(item => item.uid === replacement.newUid && item.templateId === state.target.templateId);
            if (!replacementItem || replacement.oldUid !== beforeUid || replacement.newUid === beforeUid) {
                return finish('blocked', `Fuse was acknowledged, but a fresh replacement UID for item ${beforeUid} was not confirmed.`);
            }
            itemUpBudget.ledger = recordItemUpBudgetIdentity(
                state.target.templateId, progress.itemBudgetId, replacementItem, 'fusion_replacement_confirmed'
            ) || itemUpBudget.ledger;
            itemUpBudget.ledger.lastTargetUid = replacementItem.uid;
            itemUpBudget.ledger.lastTargetFingerprint = itemIdentityFingerprint(replacementItem);
            itemUpBudget.ledger.updatedAt = Date.now();
            PersistentCache.set(itemUpBudget.key, itemUpBudget.ledger);
            progress.itemUpBudget = itemUpBudgetView(itemUpBudget.ledger);
            state.itemUpBudget = clone(progress.itemUpBudget);
            if (state.inventory.revision <= revisionBeforeFuse) {
                return finish('stale_effect_snapshot', 'A replacement UID arrived without an advancing inventory revision; no follow-up rune was sent.');
            }
            const outcome = state.lastOutcome || {};
            const freshPlan = planResult({ excludedRunes: progress.excludedRunes, patternScope: progress.patternScope });
            if (freshPlan.targetItem?.uid !== replacementItem.uid) {
                return finish('stale_effect_snapshot', 'The latest effect plan did not resolve to the confirmed replacement UID; no follow-up rune was sent.', freshPlan);
            }
            const plannedEffectAfter = freshPlan.effects.find(effect => normalizeEffectId(effect.effectId) === plannedEffectId);
            const effectValueBefore = Number(plannedEffectBefore?.current ?? 0);
            const effectValueAfter = Number(plannedEffectAfter?.current ?? 0);
            const targetDelta = effectValueAfter - effectValueBefore;
            const effectDeltas = (currentPlan.effects || []).flatMap(effect => {
                const effectId = normalizeEffectId(effect.effectId);
                const afterEffect = freshPlan.effects.find(next => normalizeEffectId(next.effectId) === effectId);
                if (!afterEffect || effectId === null) return [];
                const delta = Number(afterEffect.current ?? 0) - Number(effect.current ?? 0);
                return delta === 0 ? [] : [{
                    effectId: `0x${effectId}`, before: Number(effect.current ?? 0),
                    after: Number(afterEffect.current ?? 0), delta,
                    weightPerPoint: Number.isFinite(effect.weightPerPoint) ? effect.weightPerPoint : null
                }];
            });
            const targetWeightPerPoint = Number.isFinite(plannedEffectBefore?.weightPerPoint)
                ? plannedEffectBefore.weightPerPoint : 0;
            const targetGainWeight = Math.max(0, targetDelta * targetWeightPerPoint);
            const collateralLossWeight = effectDeltas.reduce((sum, change) => {
                if (normalizeEffectId(change.effectId) === plannedEffectId || change.delta >= 0 ||
                    !Number.isFinite(change.weightPerPoint)) return sum;
                return sum + (-change.delta * change.weightPerPoint);
            }, 0);
            const patternContext = plannedChoice?.patternContext ? clone(plannedChoice.patternContext) : null;
            const allPatternKeys = plannedChoice?.patternKeys || null;
            const patternKeys = allPatternKeys?.profession
                ? [
                    { scope: 'profession', key: allPatternKeys.profession },
                    ...(progress.patternScope === 'item' && allPatternKeys.item ? [{ scope: 'item', key: allPatternKeys.item }] : [])
                ]
                : [];
            const reliquatEstimateBefore = Number(state.reliquatEstimate) || 0;
            const reliquatUpdate = updateReliquatEstimate(targetItem, replacementItem, runeTemplateId, outcome);
            const noProgressKey = `${plannedEffectId}:${runeTemplateId}`;
            const beforeStats = parseCurrentStats(targetItem.stats || '');
            const afterStats = parseCurrentStats(replacementItem.stats || '');
            const itemWeightBefore = itemWeightModel(targetItem);
            const itemWeightAfter = itemWeightModel(replacementItem);
            const changedStatIds = [...new Set([...Object.keys(beforeStats), ...Object.keys(afterStats)])]
                .filter(effectId => (beforeStats[effectId] ?? 0) !== (afterStats[effectId] ?? 0));
            const planningContextChanged = changedStatIds.length > 0 ||
                (Number(state.reliquatEstimate) || 0) !== reliquatEstimateBefore;
            const reopenedEffectIds = planningContextChanged
                ? Object.keys(progress.excludedRunes).filter(effectId => (progress.excludedRunes[effectId] || []).length)
                : [];
            if (planningContextChanged) {
                // Rune outcomes depend on the whole item's weight and current
                // lines. Old no-progress deferrals are stale after any stat or
                // reliquat change, including collateral losses.
                progress.excludedRunes = {};
                progress.noProgressCounts = {};
            } else if (targetDelta > 0) {
                delete progress.noProgressCounts[noProgressKey];
            } else {
                progress.noProgressCounts[noProgressKey] = (progress.noProgressCounts[noProgressKey] || 0) + 1;
                if (progress.noProgressCounts[noProgressKey] >= STRATEGY_MAX_NO_PROGRESS_ATTEMPTS) {
                    progress.excludedRunes[plannedEffectId] ||= [];
                    if (!progress.excludedRunes[plannedEffectId].includes(runeTemplateId)) {
                        progress.excludedRunes[plannedEffectId].push(runeTemplateId);
                    }
                }
            }

            progress.attempts.push({
                index: progress.attempts.length + 1,
                beltUidBefore: beforeUid,
                beltUidAfter: replacement.newUid,
                itemUidBefore: beforeUid,
                itemUidAfter: replacement.newUid,
                runeTemplateId,
                effectId: `0x${plannedEffectId}`,
                effectValueBefore, effectValueAfter, targetDelta,
                statValuesBefore: Object.fromEntries((currentPlan.effects || []).map(effect => [effect.name || effect.effectId, Number(effect.current ?? 0)])),
                statValuesAfter: Object.fromEntries((freshPlan.effects || []).map(effect => [effect.name || effect.effectId, Number(effect.current ?? 0)])),
                statGoals: Object.fromEntries((freshPlan.effects || []).map(effect => [effect.name || effect.effectId, Number(effect.goal ?? 0)])),
                changedStatIds: changedStatIds.map(effectId => `0x${effectId}`),
                reopenedEffectIds: reopenedEffectIds.map(effectId => `0x${effectId}`),
                effectDeltas,
                targetGainWeight,
                collateralLossWeight,
                netWeightDelta: itemWeightAfter.knownWeight - itemWeightBefore.knownWeight,
                runeUnitPriceKamas: runePriceQuote.unitPriceKamas,
                runeUnitPriceSource: runePriceQuote.source,
                itemUpCostBeforeKamas: itemUpCostBefore,
                itemUpHistoricalCostAfterKamas: itemUpBudget.ledger.spentRuneCostKamas,
                itemUpCostAfterKamas: progress.itemUpBudget?.budgetValuationKamas ?? itemUpBudget.ledger.spentRuneCostKamas,
                patternContext,
                patternKeys,
                patternEvidence: clone(plannedChoice?.patternEvidence || null),
                noProgressCount: progress.noProgressCounts[noProgressKey] || 0,
                acknowledgement: clone(fuse.acknowledgement),
                outcome: clone(state.lastOutcome),
                statsAfter: replacementItem.stats,
                itemWeightBefore, itemWeightAfter,
                runeWeight: state.target.runeWeightOverrides?.[runeTemplateId] ?? RUNE_CATALOG[runeTemplateId]?.weight ?? null,
                reliquat: clone(reliquatUpdate),
                inventoryRevision: state.inventory.revision,
                targetRegressions: (currentPlan.effects || []).flatMap(effect => {
                    const effectId = normalizeEffectId(effect.effectId);
                    const after = Number(freshPlan.effects.find(next => normalizeEffectId(next.effectId) === effectId)?.current ?? 0);
                    return Number(effect.current) >= Number(effect.goal) && after < Number(effect.goal)
                        ? [{ effectId: effect.effectId, before: effect.current, after, goal: effect.goal }]
                        : [];
                })
            });
            progress.currentTargetUid = replacement.newUid;
            state.lastOptimization = { ...clone(progress), status: 'running', updatedAt: Date.now() };
            persistStrategyRun(progress, 'running');
            // Replan from this confirmed replacement's current stats. A rune
            // tier with repeated no-progress outcomes is only deferred until
            // every legal tier has been tried; then every tier becomes eligible
            // again, and any stat/reliquat change immediately reopens old tiers.
        }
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

    function resolveSmithmagicItemType(value) {
        const numeric = safeInteger(value);
        if (numeric !== null) return SMITHMAGIC_ITEM_TYPES.has(numeric) ? numeric : null;
        const token = String(value || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
        if (!token) return null;
        if (Number.isSafeInteger(SMITHMAGIC_TYPE_ALIASES[token])) return SMITHMAGIC_TYPE_ALIASES[token];
        for (const [typeId, name] of Object.entries(MAPPED_ITEMS_TYPES)) {
            const normalized = String(name).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
            if (token === normalized || normalized.endsWith(token)) {
                const parsed = Number(typeId);
                if (SMITHMAGIC_ITEM_TYPES.has(parsed)) return parsed;
            }
        }
        return null;
    }

    function smithmagicToolMatchesItemType(tool, itemType) {
        if (!tool || safeInteger(tool.itemType) !== itemType) return false;
        const confirmedSkillId = SMITHMAGIC_TOOL_SKILL_BY_ITEM_TYPE[itemType];
        return confirmedSkillId === undefined || safeInteger(tool.skillId) === confirmedSkillId;
    }

    function mapCellCardinalNeighbors(map, cellId) {
        const width = safeInteger(map?.metadata?.width);
        if (width === null || width < 2) return [];
        const offsets = [1, width, -1, -width];
        return [...new Set(offsets.map(offset => cellId + offset))]
            .filter(id => id >= 0 && id < (map.cells || []).length);
    }

    function mapCellNeighbors(map, cellId) {
        const width = safeInteger(map?.metadata?.width);
        if (width === null || width < 2) return [];
        const offsets = [1, width, width * 2 - 1, width - 1, -1, -width, -(width * 2 - 1), -width + 1];
        return [...new Set(offsets.map(offset => cellId + offset))]
            .filter(id => id >= 0 && id < (map.cells || []).length);
    }

    function mapCellIsAxisAligned(map, anchorCellId, candidateCellId) {
        const width = safeInteger(map?.metadata?.width);
        if (width === null || width < 2) return false;
        const difference = Math.abs(candidateCellId - anchorCellId);
        return difference === 1 || difference % width === 0;
    }

    function tableFootprintCells(map, anchorCellId, savedFootprint = null) {
        const count = map?.cells?.length || 0;
        const saved = Array.isArray(savedFootprint)
            ? [...new Set(savedFootprint.map(safeInteger).filter(id => id !== null && id >= 0 && id < count))]
            : [];
        if (saved.includes(anchorCellId) && saved.length === 2) return { cellIds: saved, source: 'saved_tool_footprint' };

        const blockedNeighbors = mapCellCardinalNeighbors(map, anchorCellId).filter(cellId => {
            const cell = map.cells[cellId];
            return cell && (cell.active === true || cell.active === 1) && cell.movement === 0 &&
                cell.object2Interactive !== true && cell.object2_interactive !== 1;
        });
        if (!blockedNeighbors.length) return { cellIds: [anchorCellId], source: 'map_anchor_only' };
        const closestDistance = Math.min(...blockedNeighbors.map(cellId => Math.abs(cellId - anchorCellId)));
        const closest = blockedNeighbors.filter(cellId => Math.abs(cellId - anchorCellId) === closestDistance);
        if (closest.length !== 1) {
            return { error: `The 1x2 table footprint around cell ${anchorCellId} is ambiguous in this map asset.`, candidates: closest };
        }
        return { cellIds: [anchorCellId, closest[0]], source: 'adjacent_blocked_footprint_cell' };
    }

    async function marketApproachCells(mapId, currentCell, requestedInteractiveCellId = null, itemType = state.target.type, interactiveElementId = null, options = {}) {
        const map = await Map.get(mapId);
        if (!Array.isArray(map?.cells) || map.cells.length === 0) return { error: `Map asset ${mapId} has no decoded cells.` };
        const interactiveCells = map.cells.filter(cell => cell?.object2Interactive === true || cell?.object2_interactive === 1)
            .map(cell => safeInteger(cell.cellId)).filter(Number.isSafeInteger);
        const resolvedItemType = resolveSmithmagicItemType(itemType);
        const tool = smithmagicToolMatchesItemType(state.lastSmithmagicTool, resolvedItemType) &&
            (state.lastSmithmagicTool.mapId === null || state.lastSmithmagicTool.mapId === undefined || safeInteger(state.lastSmithmagicTool.mapId) === safeInteger(mapId))
            ? state.lastSmithmagicTool : null;
        let targetInteractiveCell = requestedInteractiveCellId === null ? null : safeInteger(requestedInteractiveCellId);
        if (targetInteractiveCell !== null) {
            if (!interactiveCells.includes(targetInteractiveCell)) return { error: `Cell ${targetInteractiveCell} is not an interactive cell on map ${mapId}.` };
        } else {
            const rememberedAnchor = safeInteger(tool?.interactiveCellId);
            const observedElement = safeInteger(interactiveElementId ?? tool?.interactiveElementId);
            if (rememberedAnchor !== null && interactiveCells.includes(rememberedAnchor)) {
                targetInteractiveCell = rememberedAnchor;
            } else if (observedElement !== null && interactiveCells.includes(observedElement)) {
                // The live GA500 request identifies the element. Use it as a
                // map-cell anchor only when this map asset independently marks
                // the same cell as interactive.
                targetInteractiveCell = observedElement;
            } else if (tool && interactiveCells.length > 1) {
                const observedWorkCell = safeInteger(tool.workCellId ?? tool.cellId) ??
                    (state.exchangeOpen && Number.isInteger(currentCell) ? currentCell : null);
                if (observedWorkCell !== null) {
                    const distances = interactiveCells.map(cellId => {
                        const path = Map.path({ mapId, startCell: cellId, target: observedWorkCell, avoidInteractive: false, blocked: [] });
                        return path.status === 'candidate' ? { cellId, steps: safeInteger(path.steps) ?? Number.MAX_SAFE_INTEGER } : null;
                    }).filter(Boolean).sort((a, b) => a.steps - b.steps || a.cellId - b.cellId);
                    if (distances.length && (!distances[1] || distances[0].steps < distances[1].steps)) {
                        targetInteractiveCell = distances[0].cellId;
                    } else {
                        return { error: `Map ${mapId} has multiple possible smithmagic interactives and the ${MAPPED_ITEMS_TYPES[resolvedItemType] || 'item'} tool-use cell does not disambiguate them; supply interactiveCellId.` };
                    }
                } else if (interactiveCells.length === 1) {
                    targetInteractiveCell = interactiveCells[0];
                } else {
                    return { error: `Map ${mapId} has multiple possible smithmagic interactives; supply interactiveCellId or demonstrate the target tool once.` };
                }
            } else if (interactiveCells.length === 1) {
                targetInteractiveCell = interactiveCells[0];
            } else if (!interactiveCells.length) {
                return { error: `Map ${mapId} has no asset-confirmed smithmagic interactive cell or previously observed tool-use cell.` };
            } else {
                const observedWorkCell = safeInteger(tool?.workCellId) ?? (state.exchangeOpen ? safeInteger(tool?.cellId) : null);
                const observedCell = observedWorkCell === null ? null : map.cells[observedWorkCell];
                const workPath = observedWorkCell !== null && Number.isInteger(currentCell)
                    ? Map.path({ mapId, startCell: currentCell, target: observedWorkCell })
                    : { status: 'candidate' };
                if (observedWorkCell !== null && observedCell && (observedCell.active === true || observedCell.active === 1) &&
                    observedCell.movement !== 0 && workPath.status === 'candidate') {
                    return {
                        mapId, itemType: resolvedItemType,
                        interactiveCellId: safeInteger(tool?.interactiveCellId),
                        footprintCellIds: Array.isArray(tool?.footprintCellIds) ? tool.footprintCellIds.slice() : [],
                        footprintSource: 'confirmed_tool_work_cell', cells: [observedWorkCell]
                    };
                }
                return { error: `Map ${mapId} has ${interactiveCells.length} interactive cells; identify the target ${MAPPED_ITEMS_TYPES[resolvedItemType] || 'item'} tool once or supply interactiveCellId.` };
            }
        }

        const footprintInfo = options.tableFootprint === true
            ? tableFootprintCells(map, targetInteractiveCell, tool?.footprintCellIds)
            : { cellIds: [targetInteractiveCell], source: 'single_interactive_cell' };
        if (footprintInfo.error) return { error: footprintInfo.error, interactiveCellId: targetInteractiveCell, footprintCandidates: footprintInfo.candidates };
        const footprintCellIds = footprintInfo.cellIds;
        const footprintSet = new Set(footprintCellIds);
        const avoidCells = new Set((Array.isArray(options.avoidCells) ? options.avoidCells : [])
            .map(safeInteger).filter(cellId => cellId !== null && cellId >= 0 && cellId < map.cells.length));
        const neighborCells = footprintCellIds.flatMap(cellId => options.tableFootprint === true
            ? mapCellCardinalNeighbors(map, cellId) : mapCellNeighbors(map, cellId));
        const neighbors = [...new Set(neighborCells)]
            .filter(cellId => !footprintSet.has(cellId) && !avoidCells.has(cellId))
            .filter(cellId => options.tableFootprint !== true ||
                mapCellIsAxisAligned(map, targetInteractiveCell, cellId))
            .filter(cellId => {
                const cell = map.cells[cellId];
                return cell && (cell.active === true || cell.active === 1) && cell.movement !== 0 &&
                    cell.object2Interactive !== true && cell.object2_interactive !== 1;
            });
        const reachable = [];
        for (const cellId of neighbors) {
            if (Number.isInteger(currentCell)) {
                const path = Map.path({ mapId, startCell: currentCell, target: cellId, blocked: [...avoidCells] });
                if (path.status !== 'candidate') continue;
            }
            reachable.push(cellId);
        }
        if (Number.isInteger(currentCell)) {
            reachable.sort((a, b) => {
                const pathA = Map.path({ mapId, startCell: currentCell, target: a, blocked: [...avoidCells] });
                const pathB = Map.path({ mapId, startCell: currentCell, target: b, blocked: [...avoidCells] });
                return (safeInteger(pathA.steps) ?? Number.MAX_SAFE_INTEGER) -
                    (safeInteger(pathB.steps) ?? Number.MAX_SAFE_INTEGER) || a - b;
            });
        } else reachable.sort((a, b) => a - b);
        const rememberedWorkCell = safeInteger(tool?.workCellId ?? tool?.cellId);
        if (rememberedWorkCell !== null && rememberedWorkCell >= 0 && rememberedWorkCell < map.cells.length) {
            const cell = map.cells[rememberedWorkCell];
            const path = Number.isInteger(currentCell)
                ? Map.path({ mapId, startCell: currentCell, target: rememberedWorkCell, blocked: [...avoidCells] }) : { status: 'candidate', steps: 0 };
            if (!avoidCells.has(rememberedWorkCell) && cell && (cell.active === true || cell.active === 1) && cell.movement !== 0 && path.status === 'candidate') {
                const previousIndex = reachable.indexOf(rememberedWorkCell);
                if (previousIndex >= 0) reachable.splice(previousIndex, 1);
                reachable.unshift(rememberedWorkCell);
            }
        }
        return reachable.length ? { mapId, itemType: resolvedItemType, interactiveCellId: targetInteractiveCell, footprintCellIds, footprintSource: footprintInfo.source, cells: reachable } :
            { error: `No walkable adjacent cell to smithmagic interactive cell ${targetInteractiveCell} is reachable on map ${mapId}.` };
    }

    async function marketApproachCellsWithRetries(mapId, currentCell, requestedInteractiveCellId = null,
        itemType = state.target.type, interactiveElementId = null, options = {}) {
        let result = null;
        const retryablePathError = /no walkable adjacent cell|not reachable|no known path/i;
        for (let attempt = 1; attempt <= 4; attempt++) {
            result = await marketApproachCells(mapId, currentCell, requestedInteractiveCellId,
                itemType, interactiveElementId, options);
            if (!result.error || !retryablePathError.test(result.error) || attempt === 4) return result;
            pushHistory({ event: 'fm_approach_plan_retry', mapId, currentCell, attempt, reason: result.error });
            await delay([250, 500, 1000][attempt - 1]);
            const status = await Map.status();
            const position = status?.worldState?.connectionPosition;
            const liveMapId = safeInteger(status?.worldState?.currentMapId);
            if (liveMapId !== mapId || !position || position.stale === true || safeInteger(position.mapId) !== mapId) {
                return { error: `Map or Self position changed while retrying the smithmagic approach to map ${mapId}.`, mapId };
            }
            currentCell = safeInteger(position.cellId);
        }
        return result;
    }

    async function GetTargetWorkCell(type = 'belt', options = {}) {
        const itemType = resolveSmithmagicItemType(type);
        if (itemType === null) return commandResult('get_target_work_cell', 'invalid_type', { type, reason: 'Supply a supported smithmagic item type such as belt, ring, cloak, boots, amulet, hat or a mapped item type ID.' });
        const observedTool = smithmagicToolMatchesItemType(state.lastSmithmagicTool, itemType)
            ? state.lastSmithmagicTool : null;
        let tool = observedTool;
        const mapStatus = await Map.status();
        const world = mapStatus?.worldState;
        const currentMapId = safeInteger(world?.currentMapId);
        const position = world?.connectionPosition;
        const positionMapId = safeInteger(position?.mapId);
        const currentCell = position && position.stale !== true && currentMapId !== null && positionMapId === currentMapId
            ? safeInteger(position.cellId) : null;
        const hasExplicitTool = safeInteger(options.interactiveElementId) !== null || safeInteger(options.interactiveCellId) !== null;
        const mapId = safeInteger(options.mapId) ?? safeInteger(tool?.mapId) ?? safeInteger(state.smithMagicMapId) ?? currentMapId;
        if (mapId === null) return commandResult('get_target_work_cell', 'needs_position', { type, reason: 'A fresh current map is required to select a smithmagic work cell.' });
        let usedConfirmedMapFallback = false;
        if (!tool && !hasExplicitTool) {
            const fallback = CONFIRMED_SMITHMAGIC_TOOLS_BY_MAP[mapId]?.[itemType] || null;
            if (fallback) {
                tool = { ...fallback, itemType, mapId, itemTypeSource: 'confirmed_map_asset' };
                usedConfirmedMapFallback = true;
            }
        }
        if (tool?.mapId !== null && tool?.mapId !== undefined && safeInteger(tool.mapId) !== mapId) {
            if (!hasExplicitTool && safeInteger(tool.workCellId ?? tool.cellId) === null) {
                return commandResult('get_target_work_cell', 'wrong_map', { type, mapId, toolMapId: safeInteger(tool.mapId), reason: 'The recorded smithmagic tool belongs to a different map.' });
            }
            tool = null;
        }
        if (tool && !usedConfirmedMapFallback && currentMapId !== null && currentMapId !== mapId &&
            safeInteger(tool.workCellId ?? tool.cellId) === null && !hasExplicitTool) {
            return commandResult('get_target_work_cell', 'needs_tool_observation', { type, mapId, currentMapId, reason: 'Return to the map where this item-type tool was observed before selecting a work cell.' });
        }
        const characterId = safeInteger(cachedWorldState()?.character?.identity?.id);
        const actorId = safeInteger(position?.actorId ?? world?.connectionActorId);
        if (characterId !== null && actorId !== null && actorId !== characterId) {
            return commandResult('get_target_work_cell', 'needs_self_position', { mapId, cellId: currentCell, actorId, characterId, reason: 'The current cell is not correlated with confirmed Self.' });
        }

        const interactiveElementId = safeInteger(options.interactiveElementId ?? tool?.interactiveElementId);
        if (interactiveElementId === null && safeInteger(options.interactiveCellId ?? tool?.interactiveCellId) === null) {
            return commandResult('get_target_work_cell', 'needs_tool_observation', { type, itemType, reason: 'Open the matching smithmagic tool once or supply its current interactiveElementId.' });
        }
        const approaches = await marketApproachCellsWithRetries(
            mapId, currentMapId === mapId ? (safeInteger(options.startCell) ?? currentCell) : null,
            safeInteger(options.interactiveCellId ?? tool?.interactiveCellId), itemType, interactiveElementId,
            { tableFootprint: true }
        );
        if (approaches.error) return commandResult('get_target_work_cell', 'work_cell_unavailable', {
            type, itemType, mapId, interactiveElementId, interactiveCellId: safeInteger(options.interactiveCellId ?? tool?.interactiveCellId),
            reason: approaches.error, footprintCandidates: approaches.footprintCandidates || null
        });
        const candidates = approaches.cells.map(cellId => {
            const path = currentMapId === mapId && Number.isInteger(currentCell)
                ? Map.path({ mapId, startCell: safeInteger(options.startCell) ?? currentCell, target: cellId })
                : { status: 'candidate', steps: 0 };
            return { cellId, steps: safeInteger(path.steps) ?? Number.MAX_SAFE_INTEGER };
        }).filter(candidate => candidate.steps !== Number.MAX_SAFE_INTEGER)
            .sort((a, b) => a.steps - b.steps || a.cellId - b.cellId);
        if (!candidates.length) return commandResult('get_target_work_cell', 'no_reachable_work_cell', {
            type, itemType, mapId, interactiveElementId, interactiveCellId: approaches.interactiveCellId,
            reason: 'No reachable walkable cell around the 1x2 art-table footprint is available.'
        });
        const selectedCellId = candidates[0].cellId;
        if (tool) {
            tool.mapId = mapId;
            tool.interactiveCellId = approaches.interactiveCellId;
            tool.footprintCellIds = approaches.footprintCellIds.slice();
            tool.workCellId = selectedCellId;
            if (usedConfirmedMapFallback) {
                tool.observedAt = Date.now();
                state.lastSmithmagicTool = tool;
                state.smithMagicMapId = mapId;
            }
        }
        return commandResult('get_target_work_cell', 'work_cell_selected', {
            type, itemType, mapId, cellId: selectedCellId, workCellId: selectedCellId,
            interactiveElementId, interactiveCellId: approaches.interactiveCellId,
            footprintCellIds: approaches.footprintCellIds, footprintSource: approaches.footprintSource,
            candidateCount: candidates.length, candidates
        });
    }

    async function GetTargetWorkCellWithRetries(type = 'belt', options = {}) {
        let result = null;
        for (let attempt = 1; attempt <= 4; attempt++) {
            result = await GetTargetWorkCell(type, options);
            if (result.status === 'work_cell_selected') return result;
            if (!['work_cell_unavailable', 'no_reachable_work_cell'].includes(result.status) || attempt === 4) return result;
            pushHistory({ event: 'fm_work_cell_retry', mapId: result.mapId ?? options.mapId ?? null,
                attempt, reason: result.reason || result.status });
            await delay([250, 500, 1000][attempt - 1]);
        }
        return result;
    }

    function BuyRunes(type, quantity, options = {}) {
        if (buyRunesRunning || optimizationRunning) {
            return Promise.resolve(commandResult('buy_runes', 'already_running', { reason: 'An FM action is already active.' }));
        }
        buyRunesRunning = true;
        return runBuyRunes({ ...(options || {}), type, quantity }).finally(() => { buyRunesRunning = false; });
    }

    function BuyRunesBatch(requests, options = {}) {
        if (buyRunesRunning || optimizationRunning) {
            return Promise.resolve(commandResult('buy_runes_batch', 'already_running', { reason: 'An FM action is already active.' }));
        }
        buyRunesRunning = true;
        return runBuyRunesBatch(requests, options)
            .then(result => { state.lastBuyRunesBatch = clone(result); return result; })
            .finally(() => { buyRunesRunning = false; });
    }

    function WithdrawRunesFromBank(requests, options = {}) {
        if (buyRunesRunning || optimizationRunning) {
            return Promise.resolve(commandResult('withdraw_runes_from_bank', 'already_running', { reason: 'An FM optimizer, market purchase, or bank withdrawal is already active.' }));
        }
        buyRunesRunning = true;
        return runWithdrawRunesFromBank(requests, options, true)
            .then(result => { state.lastBankWithdrawal = clone(result); return result; })
            .finally(() => { buyRunesRunning = false; });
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
        if (state.bankOpen) return commandResult('buy_runes', 'blocked', { reason: 'Close the bank exchange and return to smithmagic before buying runes.' });
        if (state.kamas === null) return commandResult('buy_runes', 'blocked', { reason: 'Fresh Account.onStats kamas are required before buying.' });
        const podCheck = checkPurchasePodCapacity([{ templateId, quantity: requestedQuantity }], request);
        if (!podCheck.ok) return commandResult('buy_runes', podCheck.status, {
            templateId, requestedQuantity, podCapacity: podCheck.snapshot || null,
            podsNeeded: podCheck.podsNeeded ?? null, remainingPods: podCheck.remainingAfterPurchase ?? null,
            movementReserve: PODS_MOVEMENT_RESERVE, reason: podCheck.reason || 'The planned rune purchase does not fit with a movement reserve.'
        });

        const startedAt = Date.now(), deadline = startedAt + totalTimeoutMs;
        const progress = {
            operation: 'buy_runes', status: 'running', templateId, runeName: RUNE_CATALOG[templateId].name,
            requestedQuantity, maxUnitPrice, startedAt, purchasedQuantity: 0, purchases: [],
            purchaseSettleDelays: [], listingRefreshes: [], marketMapSettleWaitMs: 0,
            purchasePolicy: { x10BundleThreshold: RUNE_X10_SINGLE_BUY_THRESHOLD, mode: 'awaiting_listing', x10BundlePrice: null },
            podCapacity: clone(podCheck.snapshot), podsPlanned: podCheck.podsNeeded,
            movementReserve: PODS_MOVEMENT_RESERVE, remainingPodsAfterPlan: podCheck.remainingAfterPurchase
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
            const ack = await waitForPendingAckWithLateRetries(operation, pendingSentAt, ackTimeoutMs, deadline);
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
            marketVisitAvailable();
            if (state.exchangeOpen) {
                const closed = await sendAndWait('close');
                if (closed.error) return { error: closed.error, reason: `Could not close the smithmagic exchange before leaving: ${closed.reason}` };
                if (state.exchangeOpen) return { error: 'blocked', reason: 'The smithmagic exchange remains open.' };
            }
            const exitData = await Map.exitCells(originMapId);
            if (exitData?.status !== 'loaded' || !Array.isArray(exitData.candidates)) {
                return { error: 'exit_data_unavailable', reason: `No loaded exit candidates for smithmagic map ${originMapId}.` };
            }
            const requestedExitCell = request.exitCell === undefined || request.exitCell === null
                ? null : safeInteger(request.exitCell);
            const requestedReturnExitCell = request.returnExitCell === undefined || request.returnExitCell === null
                ? safeInteger(state.marketRoute?.returnExitCell) : safeInteger(request.returnExitCell);
            if (request.returnExitCell !== undefined && request.returnExitCell !== null &&
                (requestedReturnExitCell === null || requestedReturnExitCell < 0)) {
                return { error: 'invalid_return_exit_cell', reason: 'returnExitCell must be a non-negative cell ID on the market map that transitions back to smithmagic.' };
            }
            let chosenExit = null;
            if (request.exitCell !== undefined && request.exitCell !== null) {
                if (requestedExitCell === null) return { error: 'invalid_exit_cell', reason: 'exitCell must be a non-negative current-map exit candidate cell ID.' };
                chosenExit = exitData.candidates.find(item => safeInteger(item.cellId) === requestedExitCell) || null;
                if (!chosenExit) return { error: 'invalid_exit_cell', reason: `Cell ${requestedExitCell} is not a loaded exit candidate on smithmagic map ${originMapId}.` };
            } else {
                const confirmedExitCell = originMapId === ALLISTERIA_BANK_ROUTE.smithmagicMapId
                    ? ALLISTERIA_BANK_ROUTE.smithmagicExitCell : null;
                chosenExit = confirmedExitCell === null ? null :
                    (exitData.candidates.find(item => safeInteger(item.cellId) === confirmedExitCell) || null);
                if (!chosenExit) {
                    const candidates = exitData.candidates.filter(item => item.kind === 'directional_candidate' && OPPOSITE_MAP_DIRECTION[item.direction]);
                    if (!candidates.length) return { error: 'no_exit', reason: `Map ${originMapId} has no directional exit candidate; supply a demonstrated exitCell and returnDirection.` };
                    chosenExit = candidates[Math.floor(Math.random() * candidates.length)];
                }
            }
            const chosenDirection = OPPOSITE_MAP_DIRECTION[chosenExit.direction] ? chosenExit.direction : null;
            const returnDirection = request.returnDirection || state.marketRoute?.returnDirection ||
                (chosenDirection ? OPPOSITE_MAP_DIRECTION[chosenDirection] : null);
            if ((!returnDirection || !OPPOSITE_MAP_DIRECTION[returnDirection]) && requestedReturnExitCell === null) {
                return { error: 'return_route_unknown', reason: 'The selected exit has no confirmed reverse direction or returnExitCell; supply one before leaving smithmagic.' };
            }
            const expectedMarketMapId = safeInteger(request.marketMapId ?? state.marketMapId);
            const transition = await Map.changeMap({
                ...(chosenDirection ? { direction: chosenDirection } : { exitCell: chosenExit.cellId }),
                ...(expectedMarketMapId === null ? {} : { targetMapId: expectedMarketMapId }),
                timeoutMs: Math.min(mapTimeoutMs, remainingMs()), totalTimeoutMs: remainingMs()
            });
            const arrivedMapId = safeInteger(transition?.result?.mapId ?? transition?.toMapId);
            if (transition?.result?.status !== 'map_changed' || arrivedMapId === null) {
                return { error: 'exit_unconfirmed', reason: 'The selected exit did not produce a confirmed map arrival.', transition };
            }
            state.marketRoute = {
                originMapId, marketMapId: arrivedMapId, exitCell: chosenExit.cellId,
                exitDirection: chosenDirection, returnDirection, returnExitCell: requestedReturnExitCell, observedAt: Date.now()
            };
            state.smithMagicMapId = originMapId;
            state.marketMapId = arrivedMapId;
            recordMarketVisit(originMapId, arrivedMapId, chosenExit.cellId);
            return { mapId: arrivedMapId, exitCell: chosenExit.cellId, exitDirection: chosenDirection, returnDirection, returnExitCell: requestedReturnExitCell, transition };
        }

        async function returnToSmithmagicMap(originMapId, returnDirection, returnExitCell = null) {
            const current = await getMapPosition();
            if (current.mapId === originMapId) return { mapId: originMapId, alreadyThere: true };
            const exactExitCell = safeInteger(returnExitCell);
            if (exactExitCell === null && (!returnDirection || !OPPOSITE_MAP_DIRECTION[returnDirection])) {
                return { error: 'return_route_unknown', reason: 'Supply a confirmed reverse direction or returnExitCell for the smithmagic map.' };
            }
            const transition = await Map.changeMap({
                ...(exactExitCell === null ? { direction: returnDirection } : { exitCell: exactExitCell }),
                targetMapId: originMapId,
                timeoutMs: Math.min(mapTimeoutMs, remainingMs()), totalTimeoutMs: remainingMs()
            });
            const arrivedMapId = safeInteger(transition?.result?.mapId ?? transition?.toMapId);
            if (transition?.result?.status !== 'map_changed' || arrivedMapId !== originMapId) {
                return { error: 'return_unconfirmed', reason: `The reverse exit did not confirm return to smithmagic map ${originMapId}.`, transition };
            }
            return { mapId: arrivedMapId, ...(exactExitCell === null ? { direction: returnDirection } : { exitCell: exactExitCell }), transition };
        }

        async function finishAtSmithmagicMap(status, reason, fields = {}) {
            if (state.pending) return finish('blocked', `Cannot safely leave the market while ${state.pending.operation} is awaiting acknowledgement.`, fields);
            if ((request.keepMarketOpen === true || request.stayAtMarket === true) && state.marketOpen) {
                return finish(status, reason, {
                    ...fields, marketMapId: progress.marketMapId,
                    smithmagicMapId: progress.smithmagicMapId,
                    returnDirection: progress.returnDirection, returnExitCell: progress.returnExitCell,
                    finalMapId: currentMapIdFromCache(), marketOpen: true, stayedAtMarket: true
                });
            }
            if (state.marketOpen) {
                const closed = await sendAndWait('close');
                if (closed.error) return finish(closed.error, `Could not close the market exchange: ${closed.reason}`, fields);
            }
            const returned = await returnToSmithmagicMap(progress.smithmagicMapId, progress.returnDirection, progress.returnExitCell);
            if (returned.error) return finish(returned.error, returned.reason, { ...fields, return: returned });
            finishMarketVisit();
            const position = await getMapPosition();
            const approaches = await marketApproachCellsWithRetries(progress.smithmagicMapId, position.cellId,
                safeInteger(request.interactiveCellId) ?? progress.interactiveCellId ?? null,
                state.target.type,
                safeInteger(request.interactiveElementId ?? state.lastSmithmagicTool?.interactiveElementId),
                { tableFootprint: true });
            if (approaches.error) return finish('returned_but_no_interactive_path', approaches.error, { ...fields, return: returned });
            const movement = await moveToFirstReachableCell(progress.smithmagicMapId, approaches.cells, {
                timeoutMs: mapTimeoutMs, deadline
            });
            if (movement.error) {
                return finish('returned_but_not_near_interactive', movement.error,
                    { ...fields, return: returned, movement });
            }
            return finish(status, reason, {
                ...fields, return: returned, movement: movement.movement,
                movementAttempts: movement.attempts, finalMapId: progress.smithmagicMapId,
                finalCellId: movement.target
            });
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
            const returnExitCell = request.returnExitCell === undefined || request.returnExitCell === null
                ? safeInteger(state.marketRoute?.returnExitCell) : safeInteger(request.returnExitCell);
            if (request.returnExitCell !== undefined && request.returnExitCell !== null &&
                (returnExitCell === null || returnExitCell < 0)) {
                return invalid('buy_runes', 'returnExitCell must be a non-negative cell ID on the market map.');
            }
            const atMarketMap = state.marketOpen || (knownMarketMap !== null && mapPosition.mapId === knownMarketMap) || mapPosition.mapId !== originMapId;
            if (atMarketMap && mapPosition.mapId !== originMapId && !returnDirection && returnExitCell === null) {
                return finish('needs_return_route', 'Already away from smithmagic, but the route back is unknown; supply returnDirection or returnExitCell, or perform one BuyRunes run from smithmagic first.');
            }
            if (atMarketMap && !state.marketVisitActive) {
                marketVisitAvailable();
                recordMarketVisit(originMapId, mapPosition.mapId, request.exitCell ?? null, 'already_at_market');
            }
            const preflight = await marketApproachCellsWithRetries(originMapId,
                mapPosition.mapId === originMapId ? mapPosition.cellId : null,
                safeInteger(request.interactiveCellId), state.target.type,
                safeInteger(request.interactiveElementId ?? state.lastSmithmagicTool?.interactiveElementId),
                { tableFootprint: true });
            if (preflight.error) return finish('blocked', preflight.error);
            progress.interactiveCellId = preflight.interactiveCellId;
            if (state.lastSmithmagicTool && safeInteger(state.lastSmithmagicTool.itemType) === safeInteger(state.target.type)) {
                state.lastSmithmagicTool.mapId = originMapId;
                state.lastSmithmagicTool.interactiveCellId = preflight.interactiveCellId;
                state.lastSmithmagicTool.footprintCellIds = preflight.footprintCellIds.slice();
                if (preflight.cells.includes(mapPosition.cellId)) state.lastSmithmagicTool.workCellId = mapPosition.cellId;
            }
            if (!atMarketMap) {
                const left = await leaveSmithmagicMap(originMapId);
                if (left.error) return finish(left.error, left.reason);
                progress.marketMapId = left.mapId;
                progress.exitDirection = left.exitDirection;
                progress.returnDirection = left.returnDirection;
                progress.returnExitCell = left.returnExitCell;
            } else {
                progress.marketMapId = mapPosition.mapId;
                state.marketMapId = mapPosition.mapId;
                progress.returnDirection = returnDirection;
                progress.returnExitCell = returnExitCell;
            }

            if (!state.marketOpen) {
                const opened = await openMarketStep({
                    targetId: -1, marketMapId: progress.marketMapId,
                    ackTimeoutMs, totalTimeoutMs: remainingMs(), settleDelayMs
                });
                progress.marketMapSettleWaitMs = opened.marketMapSettleWaitMs ?? 0;
                if (!['market_open_confirmed', 'already_open'].includes(opened.status)) {
                    if (state.pending) return finish(opened.status, `Opening the NPC Big Store failed: ${opened.reason || 'awaiting server confirmation.'}`, { openMarket: opened });
                    return finishAtSmithmagicMap(opened.status, `Opening the NPC Big Store failed: ${opened.reason || opened.status}.`, { openMarket: opened });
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

            const compareOffers = (a, b) => a.unitPrice - b.unitPrice || b.quantity - a.quantity ||
                a.totalPrice - b.totalPrice || a.listingUid - b.listingUid;

            while (progress.purchasedQuantity < requestedQuantity) {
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

                const remainingQuantity = requestedQuantity - progress.purchasedQuantity;
                const x10BundlePrices = (listing.offers || [])
                    .filter(offer => offer.templateId === templateId && Number.isSafeInteger(offer.listingUid) && Array.isArray(offer.priceTiers))
                    .map(offer => safeInteger(offer.priceTiers[1]?.price))
                    .filter(price => price !== null && price > 0);
                const x10BundlePrice = x10BundlePrices.length ? Math.min(...x10BundlePrices) : null;
                const singlesOnly = x10BundlePrice !== null && x10BundlePrice > RUNE_X10_SINGLE_BUY_THRESHOLD;
                progress.purchasePolicy = {
                    x10BundleThreshold: RUNE_X10_SINGLE_BUY_THRESHOLD,
                    bundleTotalPriceCaps: clone(MARKET_TOTAL_PRICE_CAPS),
                    x10BundlePrice,
                    mode: singlesOnly ? 'single_units_x10_over_threshold' :
                        (x10BundlePrice === null ? 'bundle_only_x10_price_unavailable' : 'value_based_market_tiers')
                };
                const allowedPurchaseTiers = singlesOnly
                    ? MARKET_PURCHASE_TIERS.filter(tier => tier.units === 1)
                    : MARKET_PURCHASE_TIERS.filter(tier => tier.units >= 10);
                const offers = (listing.offers || []).filter(offer => offer.templateId === templateId &&
                    Number.isSafeInteger(offer.listingUid) && Array.isArray(offer.priceTiers))
                    .flatMap(offer => allowedPurchaseTiers.flatMap(tier => {
                        const index = MARKET_PURCHASE_TIERS.indexOf(tier);
                        const totalPrice = safeInteger(offer.priceTiers[index]?.price);
                        if ((tier.units > remainingQuantity && !(tier.units === 10 && !singlesOnly)) ||
                            (tier.units === 100 && tier.units > remainingQuantity) || totalPrice === null || totalPrice < 1) return [];
                        return [{
                            listingUid: offer.listingUid, marketQuantity: tier.marketQuantity,
                            quantity: tier.units, totalPrice, unitPrice: totalPrice / tier.units, stats: offer.stats
                        }];
                    })).sort(compareOffers);
                if (!offers.length) return finishAtSmithmagicMap('out_of_stock', `No available market bundle up to the remaining ${remainingQuantity} units for rune template ${templateId}.`, {
                    marketAveragePrice: progress.marketAveragePrice
                });
                const underCap = offers.filter(offer => {
                    const totalCap = maxMarketTotalPrice(offer.quantity, maxUnitPrice);
                    return totalCap !== null && offer.totalPrice <= totalCap;
                });
                if (!underCap.length) {
                    const cheapest = offers[0];
                    const maxTotalPrice = maxMarketTotalPrice(cheapest.quantity, maxUnitPrice);
                    return finishAtSmithmagicMap('price_cap_exceeded', `Cheapest eligible ${cheapest.quantity}-rune bundle totals ${cheapest.totalPrice} kamas, above its ${maxTotalPrice ?? 'configured'}-kamas bundle cap. No purchase was sent.`, {
                        observedOffer: cheapest, marketAveragePrice: progress.marketAveragePrice
                    });
                }
                const cashAvailable = sessionBudgetRemaining();
                const cashAffordable = underCap.filter(offer => cashAvailable !== null && offer.totalPrice <= cashAvailable);
                if (!cashAffordable.length) {
                    const cheapest = underCap[0];
                    return finishAtSmithmagicMap('budget_exhausted', `The cheapest eligible ${cheapest.quantity}-rune bundle costs ${cheapest.totalPrice} kamas, but only ${cashAvailable ?? 0} session-budget kamas are available. No purchase was sent.`, {
                        observedOffer: cheapest, cashAvailable: cashAvailable ?? 0, marketAveragePrice: progress.marketAveragePrice
                    });
                }
                const capacityAffordable = cashAffordable.filter(offer => checkPurchasePodCapacity([{ templateId, quantity: offer.quantity }], request).ok);
                if (!capacityAffordable.length) {
                    return finishAtSmithmagicMap('pod_capacity_insufficient', 'The selected market tier would not fit with the required movement pod; no purchase was sent.', {
                        observedOffers: cashAffordable, marketAveragePrice: progress.marketAveragePrice,
                        podCapacity: inventoryPodSnapshot(request)
                    });
                }
                const cheapest = capacityAffordable.sort(compareOffers)[0];
                const minimumPostBuyRuntime = ackTimeoutMs * 2 + MARKET_PURCHASE_SETTLE_MAX_MS;
                if (remainingMs() < minimumPostBuyRuntime) {
                    return finishAtSmithmagicMap('total_timeout', 'Not enough time remains for a confirmed purchase, its settle delay, and a fresh listing request. No purchase was sent.');
                }
                const podsBeforePurchase = inventoryPodSnapshot(request);

                const bought = await sendAndWait('buy_rune', {
                    templateId, listingUid: cheapest.listingUid, quantity: cheapest.marketQuantity,
                    purchaseUnits: cheapest.quantity, price: cheapest.totalPrice, maxUnitPrice
                });
                if (bought.error === 'ack_timeout' && request.continueOnPurchaseFailure === true &&
                    state.pending?.operation === 'buy_rune') {
                    await delay(Math.min(500, remainingMs()));
                    refreshInventory();
                    refreshKamas();
                    maybeFinishPending();
                    if (!state.pending && state.lastAcknowledgement?.operation === 'buy_rune' &&
                        state.lastAcknowledgement.result === 'purchase_confirmed') {
                        bought.error = null;
                        bought.ack = clone(state.lastAcknowledgement);
                    } else if (state.pending?.operation === 'buy_rune') {
                        const uncertain = state.pending;
                        const expected = clone(uncertain.expectedPurchase);
                        state.unresolvedMarketPurchases.push({
                            templateId: expected.templateId, listingUid: expected.listingUid,
                            quantity: expected.quantity, totalPrice: expected.totalPrice,
                            beforeQuantity: uncertain.before.quantity, beforeKamas: uncertain.before.kamas,
                            observedQuantity: itemsForTemplate(expected.templateId).reduce((sum, item) => sum + item.quantity, 0),
                            observedKamas: refreshKamas(), status: 'ack_timeout', sentAt: uncertain.sentAt,
                            reconciledAt: Date.now()
                        });
                        state.pending = null;
                        state.lastAcknowledgement = {
                            operation: 'buy_rune', result: 'ack_timeout', acknowledgedAt: Date.now(),
                            templateId: expected.templateId, listingUid: expected.listingUid
                        };
                        state.marketListings = null;
                        state.marketAveragePrice = null;
                        state.marketServerMovement = null;
                        pushHistory({ event: 'market_purchase_timeout_deferred', templateId: expected.templateId,
                            listingUid: expected.listingUid, quantity: expected.quantity });
                        return finishAtSmithmagicMap('purchase_unconfirmed',
                            `The ${expected.quantity}-rune purchase was not confirmed before timeout; it was recorded for inventory reconciliation and the next planned rune buy will proceed.`, {
                                marketAveragePrice: progress.marketAveragePrice,
                                unresolvedPurchase: clone(state.unresolvedMarketPurchases[state.unresolvedMarketPurchases.length - 1])
                            });
                    }
                }
                if (bought.error) {
                    if (state.pending) return finish(bought.error, `Rune purchase was not confirmed: ${bought.reason}.`, {
                        marketAveragePrice: progress.marketAveragePrice
                    });
                    return finishAtSmithmagicMap(bought.error, `Rune purchase was not confirmed: ${bought.reason}.`, {
                        marketAveragePrice: progress.marketAveragePrice
                    });
                }
                if (bought.ack.result !== 'purchase_confirmed') {
                    return finishAtSmithmagicMap('purchase_confirmation_mismatch', 'The inventory and/or kamas delta did not match the observed bundle size and total price; stopped without retrying.', {
                        lastAcknowledgement: bought.ack, marketAveragePrice: progress.marketAveragePrice
                    });
                }
                progress.purchasedQuantity += cheapest.quantity;
                progress.purchases.push({
                    index: progress.purchases.length + 1, listingUid: cheapest.listingUid,
                    quantity: cheapest.quantity, marketQuantity: cheapest.marketQuantity,
                    unitPrice: cheapest.unitPrice, totalPrice: cheapest.totalPrice,
                    acknowledgement: clone(bought.ack)
                });
                recordRunePodsAdded(templateId, cheapest.quantity, podsBeforePurchase);
                const purchaseSettleDelayMs = MARKET_PURCHASE_SETTLE_MIN_MS +
                    Math.floor(Math.random() * (MARKET_PURCHASE_SETTLE_MAX_MS - MARKET_PURCHASE_SETTLE_MIN_MS + 1));
                progress.purchaseSettleDelays.push({ purchaseIndex: progress.purchases.length, templateId, waitMs: purchaseSettleDelayMs });
                pushHistory({ event: 'market_purchase_settle_wait', templateId, purchaseIndex: progress.purchases.length, waitMs: purchaseSettleDelayMs });
                await delay(purchaseSettleDelayMs);
                state.marketListings = null;
                const refreshedListing = await sendAndWait('market_items_list', { templateId });
                if (refreshedListing.error) {
                    if (state.pending) return finish(refreshedListing.error, `Purchase was confirmed but the required post-purchase listing refresh is unresolved: ${refreshedListing.reason}.`, {
                        marketAveragePrice: progress.marketAveragePrice
                    });
                    return finishAtSmithmagicMap(refreshedListing.error, `Purchase was confirmed but the post-purchase listing refresh failed: ${refreshedListing.reason}.`, {
                        marketAveragePrice: progress.marketAveragePrice
                    });
                }
                const refreshed = state.marketListings;
                if (!refreshed || refreshed.templateId !== templateId) {
                    return finishAtSmithmagicMap('listing_refresh_unconfirmed', 'The market dialog stayed open, but a matching post-purchase listing snapshot was not confirmed.', {
                        marketAveragePrice: progress.marketAveragePrice
                    });
                }
                progress.listingRefreshes.push({
                    purchaseIndex: progress.purchases.length, templateId,
                    observedAt: refreshed.observedAt, offers: refreshed.offers?.length ?? 0,
                    marketOpen: state.marketOpen, afterSettleDelayMs: purchaseSettleDelayMs
                });
            }

            if (request.keepMarketOpen === true || request.stayAtMarket === true) {
                const message = request.stayAtMarket === true
                    ? `Bought ${progress.purchasedQuantity} ${RUNE_CATALOG[templateId].name}; staying on the market map to finish stock preparation.`
                    : `Bought ${progress.purchasedQuantity} ${RUNE_CATALOG[templateId].name}; staying at the Big Store for the remaining planned rune stock-ups in this market visit.`;
                return finish('completed_at_market', message, {
                    marketAveragePrice: progress.marketAveragePrice, marketMapId: progress.marketMapId,
                    smithmagicMapId: progress.smithmagicMapId, returnDirection: progress.returnDirection,
                    returnExitCell: progress.returnExitCell
                });
            }
            return finishAtSmithmagicMap('completed', `Bought ${progress.purchasedQuantity} ${RUNE_CATALOG[templateId].name} at or below ${maxUnitPrice} kamas each, returned to the smithmagic map, and moved near its interactive.`, {
                marketAveragePrice: progress.marketAveragePrice
            });
        } catch (error) {
            return finish('blocked', String(error?.message || error));
        }
    }

    async function runBuyRunesBatch(requests, options = {}) {
        if (!Array.isArray(requests) || requests.length === 0 || requests.length > 100) {
            return invalid('buy_runes_batch', 'requests must be a non-empty array of at most 100 { type, quantity } entries.');
        }
        const byTemplate = Object.create(null);
        for (const request of requests) {
            const templateId = resolveRuneTemplateId(request?.type ?? request?.templateId);
            const quantity = safeInteger(request?.quantity ?? request?.qty);
            if (templateId === null) return invalid('buy_runes_batch', 'Every request must identify a mapped Retro rune template/name.');
            if (quantity === null || quantity < 1 || quantity > MAX_BUY_RUNES_BATCH_PER_TEMPLATE) {
                return invalid('buy_runes_batch', `Each rune quantity must be between 1 and ${MAX_BUY_RUNES_BATCH_PER_TEMPLATE}.`);
            }
            const key = String(templateId);
            const entry = byTemplate[key] || { templateId, quantity: 0, maxUnitPrice: null };
            if (entry.quantity + quantity > MAX_BUY_RUNES_BATCH_PER_TEMPLATE) {
                return invalid('buy_runes_batch', `Combined quantity for rune template ${templateId} must not exceed ${MAX_BUY_RUNES_BATCH_PER_TEMPLATE}.`);
            }
            entry.quantity += quantity;
            const cap = request.maxUnitPrice === undefined ? null : safeInteger(request.maxUnitPrice);
            if (request.maxUnitPrice !== undefined && (cap === null || cap < 1 || cap > MAX_RUNE_UNIT_PRICE)) {
                return invalid('buy_runes_batch', `maxUnitPrice must be between 1 and ${MAX_RUNE_UNIT_PRICE}.`);
            }
            if (cap !== null) entry.maxUnitPrice = entry.maxUnitPrice === null ? cap : Math.min(entry.maxUnitPrice, cap);
            byTemplate[key] = entry;
        }
        const purchasePlan = [];
        for (const entry of Object.values(byTemplate)) {
            let remaining = entry.quantity;
            while (remaining > 0) {
                const quantity = Math.min(MAX_BUY_RUNES_PER_RUN, remaining);
                purchasePlan.push({ ...entry, quantity });
                remaining -= quantity;
            }
        }
        const podCheck = checkPurchasePodCapacity(purchasePlan, options);
        if (!podCheck.ok) return commandResult('buy_runes_batch', podCheck.status, {
            requests: purchasePlan, podCapacity: podCheck.snapshot || null,
            podsNeeded: podCheck.podsNeeded ?? null, remainingPods: podCheck.remainingAfterPurchase ?? null,
            movementReserve: PODS_MOVEMENT_RESERVE, reason: podCheck.reason || 'The rune batch does not fit with a movement reserve.'
        });

        const results = [];
        for (let index = 0; index < purchasePlan.length; index += 1) {
            const entry = purchasePlan[index];
            const result = await runBuyRunes({
                ...options, type: entry.templateId, quantity: entry.quantity,
                ...(entry.maxUnitPrice === null ? {} : { maxUnitPrice: entry.maxUnitPrice }),
                keepMarketOpen: index < purchasePlan.length - 1 || options.stayAtMarket === true,
                stayAtMarket: options.stayAtMarket === true,
                continueOnPurchaseFailure: options.stayAtMarket === true
            });
            results.push(result);
            const expectedStatus = index < purchasePlan.length - 1 || options.stayAtMarket === true
                ? 'completed_at_market' : 'completed';
            if (result.status !== expectedStatus) {
                const canContinue = options.stayAtMarket === true && options.continueOnFailure !== false &&
                    state.marketOpen && !state.pending && !['market_close_unconfirmed',
                        'market_close_failed', 'blocked', 'invalid_request'].includes(result.status);
                if (!canContinue) return commandResult('buy_runes_batch', result.status, {
                    requests: purchasePlan, completedRequests: results.filter(item =>
                        ['completed', 'completed_at_market'].includes(item.status)).length, results,
                    completedQuantity: results.reduce((sum, item) => sum + (safeInteger(item.purchasedQuantity) ?? 0), 0),
                    reason: result.reason || `Batch stopped during ${RUNE_CATALOG[entry.templateId].name}.`
                });
            }
        }
        if (options.stayAtMarket === true && state.marketOpen) {
            const closeSentAt = Date.now();
            const closed = await sendMapped('close', {});
            if (closed.status !== 'awaiting_server_ack') return commandResult('buy_runes_batch', 'market_close_failed', {
                requests: purchasePlan, results, reason: closed.reason || closed.blocker?.reason || 'Could not close the Big Store after stock preparation.'
            });
            const closeAck = await waitForPendingAckWithLateRetries('close', state.pending?.sentAt ?? closeSentAt,
                safeInteger(options.ackTimeoutMs ?? 8000), Date.now() + Math.max(1, safeInteger(options.ackTimeoutMs ?? 8000) * 4));
            if (closeAck.result !== 'closed' || state.marketOpen) return commandResult('buy_runes_batch', 'market_close_unconfirmed', {
                requests: purchasePlan, results, closeAck, reason: 'The Big Store close was not server-confirmed after stock preparation.'
            });
        }
        const completedRequests = results.filter(item => ['completed', 'completed_at_market'].includes(item.status)).length;
        const failures = results.filter(item => !['completed', 'completed_at_market'].includes(item.status));
        const result = commandResult('buy_runes_batch', failures.length ? 'partial' : 'completed', {
            requests: purchasePlan, results,
            completedRequests, failures,
            purchasedQuantity: results.reduce((sum, item) => sum + (safeInteger(item.purchasedQuantity) ?? 0), 0),
            podCapacity: podCheck.snapshot, finalPodCapacity: inventoryPodSnapshot(options),
            podsPlanned: podCheck.podsNeeded, movementReserve: PODS_MOVEMENT_RESERVE,
            marketVisit: marketVisitView(),
            ...(options.stayAtMarket === true ? { stayedAtMarket: true, finalMapId: currentMapIdFromCache(), marketOpen: state.marketOpen } : {}),
            ...(purchasePlan.length === 1 ? { templateId: purchasePlan[0].templateId } : {}),
            reason: failures.length ? `${failures.length} planned rune purchase(s) were not individually confirmed; inventory must be reconciled before any retry.` : undefined
        });
        state.lastBuyRunesBatch = clone(result);
        return result;
    }

    async function runWithdrawRunesFromBank(requests, options = {}, stockPreparationInternal = false) {
        const operation = 'withdraw_runes_from_bank';
        if (!stockPreparationInternal && (buyRunesRunning || optimizationRunning)) return commandResult(operation, 'blocked', {
            reason: 'Wait for the active FM stock or strategy operation to finish before starting another bank transfer.'
        });
        const requestedDeposits = options.depositRequests ?? [];
        const requestedProtectedTemplates = options.protectedTemplateIds ?? [];
        const autoDepositUnnecessaryRunes = options.depositUnnecessaryRunesForCapacity === true;
        if (!Array.isArray(requests) || requests.length > 100 || !Array.isArray(requestedDeposits) || requestedDeposits.length > 100 ||
            !Array.isArray(requestedProtectedTemplates) || requestedProtectedTemplates.length > 100) {
            return invalid(operation, 'requests, depositRequests and protectedTemplateIds must be arrays of at most 100 entries.');
        }
        const byTemplate = Object.create(null);
        for (const request of requests) {
            const templateId = resolveRuneTemplateId(request?.type ?? request?.templateId);
            const quantity = safeInteger(request?.quantity ?? request?.qty);
            if (templateId === null) return invalid(operation, 'Every request must identify a mapped Retro rune template/name.');
            if (quantity === null || quantity < 1 || quantity > MAX_BUY_RUNES_BATCH_PER_TEMPLATE) {
                return invalid(operation, `Rune quantities must be between 1 and ${MAX_BUY_RUNES_BATCH_PER_TEMPLATE}.`);
            }
            byTemplate[String(templateId)] = (byTemplate[String(templateId)] || 0) + quantity;
            if (byTemplate[String(templateId)] > MAX_BUY_RUNES_BATCH_PER_TEMPLATE) {
                return invalid(operation, `Combined quantity for rune template ${templateId} exceeds ${MAX_BUY_RUNES_BATCH_PER_TEMPLATE}.`);
            }
        }
        const plan = Object.entries(byTemplate).map(([templateId, quantity]) => ({ templateId: Number(templateId), quantity }));
        const protectedTemplateIds = new Set(plan.map(entry => entry.templateId));
        for (const value of requestedProtectedTemplates) {
            const templateId = safeInteger(value);
            if (templateId === null || !RUNE_CATALOG[templateId]) return invalid(operation, 'protectedTemplateIds must contain mapped rune template IDs.');
            protectedTemplateIds.add(templateId);
        }
        const depositPlanByUid = Object.create(null);
        for (const request of requestedDeposits) {
            const uid = safeInteger(request?.uid);
            const templateId = safeInteger(request?.templateId ?? request?.type);
            const quantity = safeInteger(request?.quantity ?? request?.qty);
            const item = uid === null ? null : state.inventory.items.find(candidate => candidate.uid === uid);
            if (uid === null || templateId === null || quantity === null || quantity < 1 || quantity > MAX_BUY_RUNES_BATCH_PER_TEMPLATE ||
                !item || item.templateId !== templateId || item.type !== 78 || item.quantity < quantity) {
                return invalid(operation, 'Every deposit request must name a current carried rune UID, templateId and available positive quantity.');
            }
            const entry = depositPlanByUid[String(uid)] || { uid, templateId, quantity: 0 };
            entry.quantity += quantity;
            if (entry.quantity > item.quantity) return invalid(operation, `Combined deposit quantity for carried UID ${uid} exceeds its current stack.`);
            depositPlanByUid[String(uid)] = entry;
        }
        let depositPlan = Object.values(depositPlanByUid);
        if (plan.length === 0 && depositPlan.length === 0) {
            return commandResult(operation, 'completed', { requests: [], depositRequests: [], withdrawals: [], deposits: [], reason: 'No bank transfers are needed.' });
        }
        const totalTimeoutMs = safeInteger(options.totalTimeoutMs ?? 180000);
        const ackTimeoutMs = safeInteger(options.ackTimeoutMs ?? 8000);
        const mapTimeoutMs = safeInteger(options.mapTimeoutMs ?? 20000);
        const settleDelayMs = safeInteger(options.settleDelayMs ?? 250);
        if (totalTimeoutMs === null || totalTimeoutMs < 10000 || totalTimeoutMs > 300000 ||
            ackTimeoutMs === null || ackTimeoutMs < 1000 || ackTimeoutMs > 20000 ||
            mapTimeoutMs === null || mapTimeoutMs < 1000 || mapTimeoutMs > 30000 ||
            settleDelayMs === null || settleDelayMs < 0 || settleDelayMs > 2000) {
            return invalid(operation, 'Use totalTimeoutMs 10000–300000, ackTimeoutMs 1000–20000, mapTimeoutMs 1000–30000 and settleDelayMs 0–2000.');
        }
        refreshInventory();
        if (state.inventory.stale) return commandResult(operation, 'blocked', { reason: 'Fresh authoritative inventory is required before bank withdrawals.' });
        if (state.pending) return commandResult(operation, 'blocked', { reason: `A ${state.pending.operation} operation is awaiting server confirmation.` });
        const mapping = getMappingInfo();
        if (mapping.protocolStatus?.verified !== true) return commandResult(operation, 'blocked', { reason: 'The active versioned Retro mapping is not verified.' });
        const startingPodCapacity = inventoryPodSnapshot(options);
        if (startingPodCapacity.status !== 'known') return commandResult(operation,
            startingPodCapacity.status === 'invalid' ? 'invalid_max_pods' : 'pod_capacity_unknown', {
                requests: plan, depositRequests: depositPlan, podCapacity: startingPodCapacity,
                reason: startingPodCapacity.reason || 'Fresh current/max pod telemetry is required before bank transfers.'
            });

        const startedAt = Date.now();
        const deadline = startedAt + totalTimeoutMs;
        const route = {
            ...ALLISTERIA_BANK_ROUTE,
            ...Object.fromEntries(Object.keys(ALLISTERIA_BANK_ROUTE).filter(key => options[key] !== undefined)
                .map(key => [key, safeInteger(options[key])]))
        };
        const progress = {
            operation, status: 'running', startedAt, requests: plan, depositRequests: depositPlan, deposits: [], withdrawals: [],
            bankTransferDelays: [], remainingRequests: [], fromMapId: null, bankMapId: route.bankMapId,
            toMapId: null, return: null, bankSnapshot: null, podCapacity: clone(startingPodCapacity),
            movementReserve: PODS_MOVEMENT_RESERVE
        };
        function finish(status, reason, fields = {}) {
            const result = commandResult(operation, status, {
                ...clone(progress), ...clone(fields), status, reason, finishedAt: Date.now(),
                bankItems: state.bankItems.filter(item => RUNE_CATALOG[item.templateId])
                    .map(item => ({ templateId: item.templateId, quantity: item.quantity }))
            });
            state.lastBankWithdrawal = clone(result);
            return result;
        }
        const remainingMs = () => Math.max(1, deadline - Date.now());

        async function waitBetweenBankTransfers(kind, templateId, quantity) {
            const delayMs = BANK_TRANSFER_DELAY_MIN_MS + Math.floor(Math.random() *
                (BANK_TRANSFER_DELAY_MAX_MS - BANK_TRANSFER_DELAY_MIN_MS + 1));
            progress.bankTransferDelays.push({ kind, templateId, quantity, delayMs });
            pushHistory({ event: 'bank_transfer_delay', kind, templateId, quantity, waitMs: delayMs });
            await delay(Math.min(delayMs, remainingMs()));
        }

        async function mapPosition() {
            const status = await Map.status();
            const world = status?.worldState;
            const mapId = safeInteger(world?.currentMapId);
            const position = world?.connectionPosition;
            if (mapId === null || !position || position.stale === true || safeInteger(position.mapId) !== mapId ||
                safeInteger(position.cellId) === null) throw new Error('Fresh client-correlated Retro map position is required for bank travel.');
            const characterId = safeInteger(cachedWorldState()?.character?.identity?.id);
            const actorId = safeInteger(position.actorId ?? world?.connectionActorId);
            if (characterId !== null && actorId !== null && actorId !== characterId) {
                throw new Error('The current map position is not correlated to confirmed Self.');
            }
            return { mapId, cellId: safeInteger(position.cellId), mapLoadedAt: safeInteger(world?.mapLoadedAt) };
        }

        async function waitForMap(mapId) {
            const until = Math.min(deadline, Date.now() + mapTimeoutMs);
            while (Date.now() < until) {
                const position = await mapPosition();
                if (position.mapId === mapId) return position;
                await delay(100);
            }
            throw new Error(`Map arrival at ${mapId} was not confirmed before timeout.`);
        }

        async function mapExit(exitCell, destinationMapId) {
            const current = await mapPosition();
            const result = await Map.changeMap({
                exitCell, targetMapId: destinationMapId,
                timeoutMs: Math.min(mapTimeoutMs, remainingMs()), totalTimeoutMs: remainingMs()
            });
            const arrived = safeInteger(result?.result?.mapId ?? result?.toMapId);
            if (result?.result?.status !== 'map_changed' || arrived !== destinationMapId) {
                throw new Error(`Exit ${exitCell} on map ${current.mapId} did not confirm arrival at ${destinationMapId}.`);
            }
            await waitForMarketMapReady(destinationMapId, deadline);
            return { fromMapId: current.mapId, toMapId: arrived, exitCell };
        }

        async function walkBesideZaapi(mapId, cellId) {
            const position = await mapPosition();
            if (position.mapId !== mapId) throw new Error(`Expected Zaapi map ${mapId}, currently on ${position.mapId}.`);
            const exits = await Map.exitCells(mapId);
            if (exits?.status !== 'loaded' || !Array.isArray(exits.candidates)) {
                throw new Error(`Cannot safely approach the Zaapi on map ${mapId} without loaded map-transition cells.`);
            }
            const avoidCells = [
                ...exits.candidates.map(candidate => safeInteger(candidate.cellId)).filter(Number.isSafeInteger),
                ...(ZAAPI_ROOM_ENTRY_CELLS_BY_MAP[mapId] || [])
            ];
            const approach = await marketApproachCellsWithRetries(mapId, position.cellId, cellId, state.target.type, null, { avoidCells });
            if (approach.error) throw new Error(approach.error);
            const moved = await moveToFirstReachableCell(mapId, approach.cells, {
                timeoutMs: mapTimeoutMs, deadline: Date.now() + remainingMs(), blocked: avoidCells
            });
            if (moved.error) throw new Error(`Could not reach a Zaapi approach cell: ${moved.error}`);
        }

        async function sendAndWait(mappedOperation, request = {}, movement = null, movementContext = null) {
            if (state.pending) return { error: 'blocked', reason: `${state.pending.operation} remains pending.` };
            const sentAt = Date.now();
            const sent = await sendMapped(mappedOperation, request, movement, movementContext);
            if (sent.status !== 'awaiting_server_ack') return { error: sent.status, reason: sent.reason || sent.blocker?.reason || sent.status, response: sent };
            const ack = await waitForPendingAckWithLateRetries(mappedOperation, state.pending?.sentAt ?? sentAt, ackTimeoutMs, deadline);
            if (ack.result === 'ack_timeout') return { error: 'ack_timeout', reason: `${mappedOperation} was sent but its server confirmation was not observed. Do not retry blindly.`, ack };
            if (ack.result === 'server_rejected') return { error: 'server_rejected', reason: `${mappedOperation} was rejected by the server.`, ack };
            if (settleDelayMs) await delay(Math.min(settleDelayMs, remainingMs()));
            refreshInventory();
            return { error: null, ack };
        }

        async function selectZaapiDestination(mapId, cellId, elementId, destinationMapId) {
            await walkBesideZaapi(mapId, cellId);
            state.subwayDestinations = [];
            const opened = await sendAndWait('open_zaapi', { interactiveElementId: elementId, skillId: route.zaapiSkillId });
            if (opened.error) throw new Error(opened.reason);
            if (!state.subwayDestinations.includes(destinationMapId)) {
                throw new Error(`The live Zaapi list did not offer map ${destinationMapId}; no destination request was sent.`);
            }
            const sentAt = Date.now();
            const sent = await sendMapped('use_subway', { mapId: destinationMapId });
            if (sent.status !== 'awaiting_server_ack') throw new Error(sent.reason || sent.blocker?.reason || 'Zaapi destination request was not sent.');
            while (Date.now() < Math.min(deadline, sentAt + mapTimeoutMs)) {
                const mapStatus = await Map.status();
                const currentMapId = safeInteger(mapStatus?.worldState?.currentMapId);
                const position = mapStatus?.worldState?.connectionPosition;
                const positionMapId = safeInteger(position?.mapId);
                const positionCellId = safeInteger(position?.cellId);
                if (currentMapId === destinationMapId && position && position.stale !== true &&
                    positionMapId === destinationMapId && positionCellId !== null) {
                    const characterId = safeInteger(cachedWorldState()?.character?.identity?.id);
                    const actorId = safeInteger(position.actorId ?? mapStatus?.worldState?.connectionActorId);
                    if (characterId !== null && actorId !== null && actorId !== characterId) {
                        throw new Error('Zaapi destination arrived with a position not correlated to confirmed Self.');
                    }
                    if (state.pending?.operation === 'use_subway') {
                        state.pending.acknowledgedAt = Date.now();
                        maybeFinishPending();
                    }
                    const ack = await waitForPendingAckWithLateRetries('use_subway', state.pending?.sentAt ?? sentAt, ackTimeoutMs, deadline);
                    if (ack.result !== 'map_arrival_confirmed') throw new Error('Zaapi map transition did not finish with a confirmed arrival.');
                    await waitForMarketMapReady(destinationMapId, deadline);
                    return { mapId: destinationMapId, ack };
                }
                if (currentMapId !== null && currentMapId !== mapId && currentMapId !== destinationMapId) {
                    throw new Error(`Zaapi transition reached unexpected map ${currentMapId}.`);
                }
                await delay(100);
            }
            throw new Error(`Zaapi destination ${destinationMapId} did not produce a live map arrival.`);
        }

        async function openBankAndLoadStorage() {
            if (!state.bankOpen) {
                state.bankDialogOpen = false;
                state.bankQuestion = null;
                state.bankStorageListObservedAt = null;
                state.bankStorageSessionId = null;
                const dialog = await sendAndWait('open_bank_dialog', { dialogId: BANK_WITHDRAWAL_DIALOG_ID });
                if (dialog.error) throw new Error(dialog.reason);
                const questionDeadline = Math.min(deadline, Date.now() + ackTimeoutMs);
                while (!state.bankQuestion && Date.now() < questionDeadline) await delay(50);
                const question = state.bankQuestion;
                const replyId = safeInteger(options.bankDialogReplyId ?? BANK_WITHDRAWAL_REPLY_ID);
                if (!question || !question.replyIds.includes(replyId)) {
                    throw new Error('The live bank dialog did not contain the recorded bank-access reply; no dialog choice was sent.');
                }
                const replied = await sendAndWait('reply_bank_dialog', { questionId: question.questionId, replyId });
                if (replied.error) throw new Error(replied.reason);
            }
            const sessionId = safeInteger(state.bankSessionId);
            if (!state.bankOpen || sessionId === null || state.bankOpenedAt === null) {
                throw new Error('The current bank exchange session was not server-confirmed.');
            }
            const snapshotDeadline = Math.min(deadline, Date.now() + Math.max(ackTimeoutMs, BANK_STORAGE_QUIET_MS + 5000));
            while (Date.now() < snapshotDeadline) {
                if (!state.bankOpen || state.bankSessionId !== sessionId) {
                    throw new Error('The bank exchange session changed before its storage snapshot settled.');
                }
                const observedAt = state.bankStorageListObservedAt;
                if (state.bankStorageSessionId === sessionId && observedAt !== null &&
                    observedAt >= state.bankOpenedAt && Date.now() - observedAt >= BANK_STORAGE_QUIET_MS) {
                    return { sessionId, observedAt, revision: state.bankRevision, itemCount: state.bankItems.length };
                }
                await delay(Math.min(100, Math.max(1, snapshotDeadline - Date.now())));
            }
            throw new Error('The current bank storage snapshot did not arrive and remain complete for the quiet period.');
        }

        try {
            let initialPosition = await mapPosition();
            progress.fromMapId = initialPosition.mapId;
            if (initialPosition.mapId === route.zaapiHubMapId && !state.bankOpen) {
                if (state.marketOpen) throw new Error('Close the rune market before beginning bank preparation from the Zaapi hub.');
                if (state.exchangeOpen) {
                    const closed = await sendAndWait('close');
                    if (closed.error || state.exchangeOpen) throw new Error(closed.reason || 'Could not close smithmagic before leaving the Zaapi hub.');
                }
                await mapExit(route.bankEntryCell, route.bankMapId);
                progress.toMapId = route.bankMapId;
                initialPosition = await mapPosition();
            } else if (initialPosition.mapId === route.marketMapId && !state.bankOpen) {
                if (state.marketOpen) throw new Error('Close the rune market before beginning bank preparation.');
                if (state.exchangeOpen) {
                    const closed = await sendAndWait('close');
                    if (closed.error || state.exchangeOpen) throw new Error(closed.reason || 'Could not close the exchange before bank preparation.');
                }
                await selectZaapiDestination(route.marketMapId, route.outboundZaapiCell, route.outboundZaapiElementId, route.zaapiHubMapId);
                await mapExit(route.bankEntryCell, route.bankMapId);
                progress.toMapId = route.bankMapId;
                initialPosition = await mapPosition();
            }
            if (initialPosition.mapId === route.smithmagicMapId) {
                if (state.marketOpen) throw new Error('Close the rune market before starting a bank trip.');
                if (state.exchangeOpen) {
                    const closed = await sendAndWait('close');
                    if (closed.error || state.exchangeOpen) throw new Error(closed.reason || 'Could not close smithmagic before leaving for the bank.');
                }
                await mapExit(route.smithmagicExitCell, route.marketMapId);
                await selectZaapiDestination(route.marketMapId, route.outboundZaapiCell, route.outboundZaapiElementId, route.zaapiHubMapId);
                await mapExit(route.bankEntryCell, route.bankMapId);
                progress.toMapId = route.bankMapId;
            } else if (initialPosition.mapId !== route.bankMapId && !state.bankOpen) {
                throw new Error(`Bank automation starts on smithmagic map ${route.smithmagicMapId} or bank map ${route.bankMapId}; current map is ${initialPosition.mapId}.`);
            }

            const bankSnapshot = await openBankAndLoadStorage();
            progress.bankSnapshot = clone(bankSnapshot);
            if (autoDepositUnnecessaryRunes && plan.length) {
                if (!state.bankOpen) throw new Error('Keep the bank exchange open while calculating deposits and withdrawals.');
                const capacity = inventoryPodSnapshot(options);
                if (capacity.status !== 'known') {
                    return finish('pod_capacity_unknown', 'Fresh pod capacity is required before freeing space for target runes.', {
                        podCapacity: capacity, bankLeftOpen: state.bankOpen
                    });
                }
                const requestedPods = plan.reduce((sum, entry) => {
                    const bankQuantity = state.bankItems.filter(item => item.templateId === entry.templateId)
                        .reduce((quantity, item) => quantity + Math.max(0, safeInteger(item.quantity) ?? 0), 0);
                    const requestedQuantity = options.allowPartialForPods === true
                        ? Math.min(entry.quantity, bankQuantity) : entry.quantity;
                    return sum + requestedQuantity * (runeInventoryPodWeight(entry.templateId) ?? 0);
                }, 0);
                const alreadyPlannedDeposits = depositPlan.reduce((sum, entry) =>
                    sum + entry.quantity * (runeInventoryPodWeight(entry.templateId) ?? 0), 0);
                let podsToFree = Math.max(0, requestedPods + PODS_MOVEMENT_RESERVE - capacity.free - alreadyPlannedDeposits);
                if (podsToFree > 0) {
                    const candidates = state.inventory.items.filter(item => item.type === 78 && item.quantity > 0 &&
                        !protectedTemplateIds.has(item.templateId)).slice()
                        .sort((a, b) => b.quantity - a.quantity || a.uid - b.uid);
                    for (const item of candidates) {
                        if (podsToFree <= 0) break;
                        const existing = depositPlan.find(entry => entry.uid === item.uid);
                        const alreadyPlanned = existing?.quantity || 0;
                        const quantity = Math.min(podsToFree, Math.max(0, item.quantity - alreadyPlanned));
                        if (quantity <= 0) continue;
                        if (existing) existing.quantity += quantity;
                        else depositPlan.push({ uid: item.uid, templateId: item.templateId, quantity });
                        podsToFree -= quantity * (runeInventoryPodWeight(item.templateId) ?? 0);
                    }
                }
                progress.depositRequests = clone(depositPlan);
                if (podsToFree > 0 && options.allowPartialForPods !== true) return finish('bank_open_capacity_blocked',
                    'There is not enough carried rune stock unrelated to this target to free the required pods; relevant runes were preserved.', {
                        podCapacity: capacity, remainingPodsToFree: podsToFree, bankLeftOpen: state.bankOpen
                    });
            }
            for (const entry of depositPlan) {
                if (!state.bankOpen) throw new Error('The bank exchange closed before all planned deposits and withdrawals; transfers must share one open bank session.');
                const carried = state.inventory.items.find(item => item.uid === entry.uid && item.templateId === entry.templateId && item.type === 78);
                if (!carried || carried.quantity < entry.quantity) {
                    throw new Error(`Carried rune UID ${entry.uid} changed before its planned bank deposit.`);
                }
                const inventoryQuantityBefore = itemsForTemplate(entry.templateId)
                    .reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0);
                const storageQuantityBefore = state.bankItems.filter(item => item.templateId === entry.templateId)
                    .reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0);
                const moved = await sendAndWait('deposit_bank', {}, {
                    sign: '+', uid: entry.uid, templateId: entry.templateId, quantity: entry.quantity
                }, { storageQuantityBefore, inventoryQuantityBefore });
                if (moved.error) throw new Error(moved.reason);
                if (moved.ack.result !== 'bank_deposit_confirmed') {
                    throw new Error('Bank deposit lacked both storage and carried-inventory confirmation.');
                }
                progress.deposits.push({
                    templateId: entry.templateId, runeName: RUNE_CATALOG[entry.templateId]?.name || carried.name || `Rune ${entry.templateId}`,
                    inventoryUid: entry.uid, quantity: entry.quantity,
                    storageQuantityAfter: moved.ack.storageQuantityAfter,
                    inventoryQuantityAfter: moved.ack.inventoryQuantityAfter
                });
                await waitBetweenBankTransfers('deposit', entry.templateId, entry.quantity);
            }
            progress.depositRequests = clone(depositPlan);
            progress.podCapacityAfterDeposits = clone(inventoryPodSnapshot(options));
            let withdrawalPlan = plan;
            if (options.allowPartialForPods === true) {
                const capacity = inventoryPodSnapshot(options);
                if (capacity.status !== 'known') return finish('pod_capacity_unknown',
                    'Fresh pod capacity is required before bank withdrawals.', {
                        podCapacityAfterDeposits: capacity, bankLeftOpen: state.bankOpen
                    });
                const allocated = allocateBankWithdrawalsWithinPods(
                    plan, state.bankItems, Math.max(0, capacity.free - PODS_MOVEMENT_RESERVE)
                );
                withdrawalPlan = allocated.withdrawals;
                progress.withdrawalPlan = clone(withdrawalPlan);
                progress.capacityDeferredRequests = clone(allocated.capacityDeferredRequests);
                progress.bankShortageRequests = clone(allocated.bankShortageRequests);
                progress.podCapacityAfterDeposits = clone(capacity);
            } else {
                const podCheck = checkPurchasePodCapacity(plan, options);
                if (!podCheck.ok) return finish('bank_open_capacity_blocked',
                    podCheck.reason || 'Bank deposits are confirmed, but the planned withdrawal does not fit; bank left open.', {
                        podCapacityAfterDeposits: podCheck.snapshot || progress.podCapacityAfterDeposits,
                        podsNeeded: podCheck.podsNeeded ?? null, remainingPods: podCheck.remainingAfterPurchase ?? null,
                        movementReserve: PODS_MOVEMENT_RESERVE, bankLeftOpen: state.bankOpen
                    });
                progress.podCapacityAfterDeposits = clone(podCheck.snapshot);
            }
            const withdrawals = [];
            const withdrawnByTemplate = Object.create(null);
            for (const entry of withdrawalPlan) {
                if (!state.bankOpen) throw new Error('The bank exchange closed before requested rune withdrawals; keep it open through every bank transfer.');
                let need = entry.quantity;
                const stacks = state.bankItems.filter(item => item.templateId === entry.templateId && item.quantity > 0)
                    .sort((a, b) => b.quantity - a.quantity || a.uid - b.uid);
                for (const stack of stacks) {
                    if (!need) break;
                    const quantity = Math.min(need, stack.quantity);
                    const beforePods = inventoryPodSnapshot(options);
                    const capacity = checkPurchasePodCapacity([{ templateId: entry.templateId, quantity }], options);
                    if (!capacity.ok) throw new Error(capacity.reason || 'Fresh pod capacity no longer permits the planned bank withdrawal.');
                    const storageQuantityBefore = state.bankItems.filter(item => item.templateId === entry.templateId)
                        .reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0);
                    const inventoryQuantityBefore = itemsForTemplate(entry.templateId)
                        .reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0);
                    const moved = await sendAndWait('withdraw_bank', {}, {
                        sign: '-', uid: stack.uid, templateId: entry.templateId, quantity
                    }, { storageQuantityBefore, inventoryQuantityBefore });
                    if (moved.error) throw new Error(moved.reason);
                    if (moved.ack.result !== 'bank_withdrawal_confirmed') throw new Error('Bank withdrawal lacked both storage and inventory confirmation.');
                    recordRunePodsAdded(entry.templateId, quantity, beforePods);
                    withdrawals.push({
                        templateId: entry.templateId, runeName: RUNE_CATALOG[entry.templateId].name,
                        storageUid: stack.uid, quantity, storageQuantityAfter: moved.ack.storageQuantityAfter,
                        inventoryQuantityAfter: moved.ack.inventoryQuantityAfter
                    });
                    withdrawnByTemplate[String(entry.templateId)] =
                        (withdrawnByTemplate[String(entry.templateId)] || 0) + quantity;
                    await waitBetweenBankTransfers('withdraw', entry.templateId, quantity);
                    need -= quantity;
                }
            }
            const remaining = plan.map(entry => ({
                type: entry.templateId,
                quantity: Math.max(0, entry.quantity - (withdrawnByTemplate[String(entry.templateId)] || 0))
            })).filter(entry => entry.quantity > 0);
            progress.withdrawals = withdrawals;
            progress.remainingRequests = remaining;
            if (withdrawals.length > 0 && state.bankOpen) {
                progress.bankCloseSettleDelayMs = BANK_CLOSE_SETTLE_MS;
                pushHistory({ event: 'bank_withdrawals_settled_before_close', count: withdrawals.length, waitMs: BANK_CLOSE_SETTLE_MS });
                await delay(BANK_CLOSE_SETTLE_MS);
            }
            if (state.bankOpen) {
                const closed = await sendAndWait('close');
                if (closed.error || state.bankOpen) throw new Error(closed.reason || 'The bank exchange did not close before returning.');
            }

            const afterBank = await mapPosition();
            if (afterBank.mapId === route.bankMapId) await mapExit(route.bankReturnCell, route.zaapiHubMapId);
            const atHub = await mapPosition();
            if (atHub.mapId === route.zaapiHubMapId) {
                await selectZaapiDestination(route.zaapiHubMapId, route.returnZaapiCell, route.returnZaapiElementId, route.marketMapId);
            }
            const atMarket = await mapPosition();
            if (options.returnToMarketMap === true && atMarket.mapId === route.marketMapId) {
                progress.return = { mapId: atMarket.mapId, cellId: atMarket.cellId, exchangeOpen: state.exchangeOpen, smithmagicReopened: false };
                return finish(remaining.length ? 'partial' : 'completed', remaining.length
                    ? 'Withdrew available banked runes and returned to the market map for any requested purchases.'
                    : 'Withdrew all requested banked runes and returned to the market map without entering the smithmagic workshop.');
            }
            if (atMarket.mapId === route.marketMapId) await mapExit(route.smithmagicReturnCell, route.smithmagicMapId);
            const atHome = await mapPosition();
            if (atHome.mapId !== route.smithmagicMapId) throw new Error(`Bank stock was withdrawn but return to smithmagic map ${route.smithmagicMapId} was not confirmed.`);
            const reopenSmithmagic = options.reopenSmithmagic !== false;
            if (reopenSmithmagic) {
                const tool = state.lastSmithmagicTool;
                if (!tool || tool.mapId !== route.smithmagicMapId || safeInteger(tool.interactiveElementId) === null) {
                    throw new Error('Returned to the workshop, but the current smithmagic interactive must be freshly identified before reopening.');
                }
                const targetItem = selectedTargetItem();
                const reopened = await openItemStep({
                    interactiveElementId: tool.interactiveElementId,
                    interactiveCellId: tool.interactiveCellId,
                    skillId: tool.skillId,
                    ackTimeoutMs, totalTimeoutMs: Math.min(55000, remainingMs()), mapTimeoutMs, settleDelayMs
                }, targetItem, 'open_item');
                if (!['open_confirmed', 'already_open'].includes(reopened.status) || !state.exchangeOpen) {
                    throw new Error(`Returned to smithmagic but reopening its tool was not confirmed: ${reopened.reason || reopened.status}.`);
                }
            }
            progress.return = { mapId: atHome.mapId, cellId: (await mapPosition()).cellId, exchangeOpen: state.exchangeOpen, smithmagicReopened: reopenSmithmagic };
            return finish(remaining.length ? 'partial' : 'completed', remaining.length
                ? 'Withdrew available banked runes; remaining requested quantities can be purchased after replanning.'
                : (reopenSmithmagic
                    ? 'Withdrew all requested banked runes and returned to the confirmed smithmagic exchange.'
                    : 'Withdrew all requested banked runes and returned to the smithmagic map with its exchange closed.'));
        } catch (error) {
            return finish(state.pending ? 'acknowledgement_ambiguous' : 'blocked', String(error?.message || error), {
                pending: state.pending ? { operation: state.pending.operation, sentAt: state.pending.sentAt } : null,
                currentMapId: safeInteger((await Map.status().catch(() => null))?.worldState?.currentMapId)
            });
        }
    }

    async function runRuneStockFor(request = {}) {
        const operation = 'rune_stock_for';
        const templateId = safeInteger(request.templateId ?? request.itemDefinition?.id ??
            (String(request.itemName || '').toLowerCase().includes('rasbou') ? EXAMPLE_BELT_TEMPLATE_ID : null));
        const itemCount = safeInteger(request.itemCount ?? request.count ?? 10);
        const reservePerTier = safeInteger(request.reservePerTier ?? STRATEGY_RESTOCK_RESERVE_UNITS);
        const targetPercentOfMax = safeInteger(request.targetPercentOfMax ?? DEFAULT_TARGET_PERCENT_OF_MAX);
        if (templateId === null || templateId < 0) return invalid(operation, 'templateId or a recognized Rasboulaire itemName is required.');
        if (itemCount === null || itemCount < 1 || itemCount > 100) return invalid(operation, 'itemCount must be between 1 and 100.');
        if (reservePerTier === null || reservePerTier < 0 || reservePerTier > 100) return invalid(operation, 'reservePerTier must be between 0 and 100.');
        if (targetPercentOfMax === null || targetPercentOfMax < 90 || targetPercentOfMax > 100) {
            return invalid(operation, 'targetPercentOfMax must be an integer from 90 through 100.');
        }
        if (buyRunesRunning || optimizationRunning || state.pending) return commandResult(operation, 'blocked', {
            reason: 'Wait for the active FM request to finish before starting rune-stock preparation.'
        });
        refreshInventory();
        if (state.inventory.stale) return commandResult(operation, 'blocked', { reason: 'Fresh authoritative inventory is required for rune-stock planning.' });
        const definition = templateId === EXAMPLE_BELT_TEMPLATE_ID && request.itemDefinition === undefined
            ? {
                id: EXAMPLE_BELT_TEMPLATE_ID, name: EXAMPLE_BELT_NAME, type: EXAMPLE_BELT_TYPE,
                level: 182, statsTemplate: EXAMPLE_BELT_STATS_TEMPLATE,
                effectAliases: ITEM_EFFECT_FIELD_ALIASES[EXAMPLE_BELT_TEMPLATE_ID]
            }
            : request.itemDefinition;
        if (!definition || safeInteger(definition.id) !== templateId || typeof definition.name !== 'string' ||
            safeInteger(definition.type) === null || typeof definition.statsTemplate !== 'string' || !definition.statsTemplate) {
            return invalid(operation, 'Supply the item catalog definition (id, name, type, statsTemplate); prep does not inspect live item instances.');
        }
        const itemType = safeInteger(definition.type);
        if (!MAPPED_ITEMS_TYPES[itemType] || !SMITHMAGIC_ITEM_TYPES.has(itemType)) {
            return invalid(operation, `Catalog item.type ${itemType} is not a supported smithmagic equipment type.`);
        }
        const templateEffects = parseTemplate(definition.statsTemplate);
        if (!templateEffects.length) return commandResult(operation, 'plan_blocked', {
            templateId, reason: 'The catalog statsTemplate did not contain parseable effect ranges.'
        });
        const weightOverrides = normalizeWeightOverrides(
            request.effectWeightOverrides ?? definition.effectWeightOverrides,
            request.runeWeightOverrides ?? definition.runeWeightOverrides
        );
        if (weightOverrides === null) return invalid(operation, 'Effect/rune weight overrides must map IDs to non-negative finite numbers.');

        const previousTarget = clone(state.target), previousSelectedUid = state.selectedItemUid;
        const estimatedByTemplate = Object.create(null);
        const itemPlans = [];
        try {
            state.target = {
                templateId, name: definition.name, type: itemType, category: MAPPED_ITEMS_TYPES[itemType],
                level: safeInteger(definition.level), statsTemplate: definition.statsTemplate,
                effectAliases: definition.effectAliases && typeof definition.effectAliases === 'object'
                    ? definition.effectAliases : (ITEM_EFFECT_FIELD_ALIASES[templateId] || {}),
                effectPriorities: {}, effectWeightOverrides: weightOverrides.effects,
                runeWeightOverrides: weightOverrides.runes, targetPercentOfMax, instanceIndex: null,
                effectIds: templateEffects.map(effect => effect.effectId)
            };
            state.selectedItemUid = null;
            const zeroStats = templateEffects.map(effect => `${effect.effectId}#0##`).join(',');
            const baselineItem = {
                uid: null, templateId, type: itemType, level: safeInteger(definition.level), stats: zeroStats
            };
            const effectPlan = effectPlans(baselineItem);
            const unresolvedEffects = effectPlan.plans.filter(effect => effect.status === 'unresolved' || effect.status === 'weight_unresolved');
            if (unresolvedEffects.length || effectPlan.weightModel.coverage !== 'complete') return commandResult(operation, 'plan_blocked', {
                templateId,
                reason: 'Every catalog effect and legal rune tier must have confirmed mappings and weights before stock quantities can be projected.',
                unresolvedEffects, itemWeight: effectPlan.weightModel
            });
            itemPlans.push({
                templateId, source: 'catalog_zero_stats',
                effects: effectPlan.plans.map(effect => ({
                    effectId: effect.effectId, name: effect.name, current: effect.current, goal: effect.goal, status: effect.status
                }))
            });
            for (const effect of effectPlan.plans) {
                if (effect.status !== 'below_target') continue;
                for (const choice of effect.runeChoices || []) {
                    const choiceTemplateId = safeInteger(choice.templateId);
                    const estimated = safeInteger(choice.estimatedUnitsNeeded);
                    if (choiceTemplateId === null || !RUNE_CATALOG[choiceTemplateId] || estimated === null || estimated <= 0) continue;
                    const row = estimatedByTemplate[String(choiceTemplateId)] || {
                        templateId: choiceTemplateId, name: RUNE_CATALOG[choiceTemplateId].name,
                        maxEstimatedPerItem: 0, maxSingleItemTarget: 0, effects: []
                    };
                    row.maxEstimatedPerItem = Math.max(row.maxEstimatedPerItem, estimated);
                    row.maxSingleItemTarget = Math.max(row.maxSingleItemTarget, estimated + STRATEGY_RESTOCK_RESERVE_UNITS);
                    if (!row.effects.includes(effect.name)) row.effects.push(effect.name);
                    estimatedByTemplate[String(choiceTemplateId)] = row;
                }
            }
            // Fixed template effects (e.g. Rasboulaire Range 1) can be absent
            // from individual instances even though min === max in items.json.
            // Prep from zero includes one legal restoration increment per
            // planned item, plus the shared reserve, without reading live item stats.
            for (const effect of templateEffects) {
                if (effect.min !== effect.max) continue;
                const verified = VERIFIED_EFFECTS[effect.effectId];
                for (const rune of verified?.runes || []) {
                    if (rune.value > effect.max) continue;
                    const runeTemplateId = safeInteger(rune.templateId);
                    if (runeTemplateId === null || !RUNE_CATALOG[runeTemplateId]) continue;
                    const row = estimatedByTemplate[String(runeTemplateId)] || {
                        templateId: runeTemplateId, name: RUNE_CATALOG[runeTemplateId].name,
                        maxEstimatedPerItem: 0, maxSingleItemTarget: 0, effects: []
                    };
                    row.maxEstimatedPerItem = Math.max(row.maxEstimatedPerItem, 1);
                    row.maxSingleItemTarget = Math.max(row.maxSingleItemTarget, 1 + STRATEGY_RESTOCK_RESERVE_UNITS);
                    if (!row.effects.includes(verified.name)) row.effects.push(verified.name);
                    estimatedByTemplate[String(runeTemplateId)] = row;
                }
            }
        } finally {
            state.target = previousTarget;
            state.selectedItemUid = previousSelectedUid;
        }

        const currentQuantities = runeQuantitiesLocal();
        const targetRows = Object.values(estimatedByTemplate).map(row => {
            const necessaryQuantity = row.maxEstimatedPerItem * itemCount + reservePerTier;
            const targetQuantity = Math.max(MIN_STOCK_RUN_VALUE, necessaryQuantity);
            return {
                ...row, necessaryQuantity, minimumStockPerRuneTemplate: MIN_STOCK_RUN_VALUE, targetQuantity,
                carriedQuantity: currentQuantities[String(row.templateId)] || 0,
                bankShortage: Math.max(0, targetQuantity - (currentQuantities[String(row.templateId)] || 0))
            };
        }).sort((a, b) => a.templateId - b.templateId);
        if (targetRows.length === 0) return commandResult(operation, 'no_legal_runes_needed', {
            templateId, itemCount, itemPlans,
            reason: 'The catalog zero-to-maximum range provides no legal rune scenarios for this template; no runes were deposited or purchased.'
        });
        if (targetRows.some(row => row.targetQuantity > MAX_BUY_RUNES_BATCH_PER_TEMPLATE)) return commandResult(operation, 'plan_too_large', {
            templateId, itemCount, targets: targetRows,
            reason: `The computed request exceeds the ${MAX_BUY_RUNES_BATCH_PER_TEMPLATE}-unit per-template safety limit.`
        });
        const withdrawalRequests = targetRows.filter(row => row.bankShortage > 0)
            .map(row => ({ type: row.templateId, quantity: row.bankShortage }));
        const protectedTemplateIds = targetRows.map(row => row.templateId);
        const startingPods = inventoryPodSnapshot(request);
        const startingKamas = refreshKamas();
        if (startingPods.status !== 'known' || startingKamas === null) return commandResult(operation, 'blocked', {
            templateId, itemCount, targets: targetRows, podCapacity: startingPods,
            reason: 'Fresh Kamas and known current/max pod telemetry are required before stock preparation.'
        });

        // Relevant rune families stay carried regardless of their quantity.
        // Only plan deposits from unrelated rune stacks, and only if they are
        // needed to fit the requested bank withdrawals plus the movement pod.
        const requestedPods = withdrawalRequests.reduce((sum, entry) =>
            sum + entry.quantity * (runeInventoryPodWeight(entry.type) ?? 0), 0);
        let podsToFree = Math.max(0, requestedPods + PODS_MOVEMENT_RESERVE - startingPods.free);
        const depositRequests = [];
        const unrelatedStacks = state.inventory.items.filter(item => item.type === 78 && item.quantity > 0 &&
            !protectedTemplateIds.includes(item.templateId))
            .slice().sort((a, b) => b.quantity - a.quantity || a.uid - b.uid);
        for (const item of unrelatedStacks) {
            if (podsToFree <= 0) break;
            const quantity = Math.min(podsToFree, item.quantity);
            if (quantity > 0) depositRequests.push({ uid: item.uid, templateId: item.templateId, quantity });
            podsToFree -= quantity;
        }
        const totalDeposits = depositRequests.reduce((sum, entry) => sum + entry.quantity, 0);
        const totalRequestedStock = targetRows.reduce((sum, row) => sum + row.targetQuantity, 0);
        if (request.dryRun === true) return commandResult(operation, 'planned', {
            templateId, itemCount, targetPercentOfMax, reservePerTier, itemPlans, targets: targetRows,
            planningBasis: `the FM planner estimate from zero stats to target for every legal rune tier, scaled to itemCount plus one shared reserve per tier; every target rune template has a minimum stock of ${MIN_STOCK_RUN_VALUE}`,
            totalRequestedStock, depositRequests, withdrawalRequests, podsToFree: Math.max(0, podsToFree),
            protectedTemplateIds, startingKamas, startingPodCapacity: startingPods,
            reason: 'Dry run only: no bank, market, item-exchange, or fusion action was sent.'
        });
        if (totalDeposits === 0 && withdrawalRequests.length === 0) return commandResult(operation, 'already_stocked', {
            templateId, itemCount, targets: targetRows, totalRequestedStock,
            podCapacity: startingPods, kamas: startingKamas,
            reason: 'The carried mapped rune stock already meets the projected target; no bank or market action is needed.'
        });

        const smithmagicMapId = safeInteger(request.smithmagicMapId) ?? ALLISTERIA_BANK_ROUTE.smithmagicMapId;
        const workCell = await GetTargetWorkCellWithRetries(itemType, { mapId: smithmagicMapId });
        if (workCell.status !== 'work_cell_selected') return commandResult(operation, 'work_cell_unavailable', {
            templateId, itemCount, targets: targetRows, workCell,
            reason: workCell.reason || 'The current smithmagic work cell could not be resolved for safe market return.'
        });

        buyRunesRunning = true;
        let bankResult = null, marketResult = null, afterBankPods = null, afterBankQuantities = {};
        const marketPasses = [];
        try {
            const cachedBankHasRequestedRunes = state.bankInventoryKnown && withdrawalRequests.some(entry =>
                state.bankItems.some(item => item.templateId === entry.type && (safeInteger(item.quantity) ?? 0) > 0));
            if (state.bankInventoryKnown && !cachedBankHasRequestedRunes && depositRequests.length === 0) {
                bankResult = {
                    controller: 'retro-smithmagic', operation: 'withdraw_runes_from_bank', status: 'partial',
                    requests: clone(withdrawalRequests), depositRequests: [], deposits: [], withdrawals: [],
                    remainingRequests: clone(withdrawalRequests), cachedSnapshotReused: true,
                    bankSnapshot: {
                        revision: state.bankRevision, observedAt: state.bankInventoryObservedAt,
                        itemCount: state.bankItems.length
                    },
                    reason: 'Skipped a repeat bank trip: the complete same-context bank snapshot contains none of the missing requested rune templates.'
                };
            } else {
                bankResult = await runWithdrawRunesFromBank(withdrawalRequests, {
                    ...request, depositUnnecessaryRunesForCapacity: true, allowPartialForPods: true,
                    protectedTemplateIds, smithmagicMapId,
                    interactiveElementId: workCell.interactiveElementId,
                    interactiveCellId: workCell.interactiveCellId,
                    reopenSmithmagic: false, returnToMarketMap: true,
                    totalTimeoutMs: Math.min(safeInteger(request.totalTimeoutMs ?? 180000) ?? 180000, 300000)
                }, true);
            }
            if (!['completed', 'partial'].includes(bankResult.status)) return commandResult(operation, bankResult.status, {
                templateId, itemCount, targets: targetRows, deposits: bankResult.deposits || [],
                withdrawals: bankResult.withdrawals || [], bank: bankResult,
                reason: bankResult.reason || 'The bank phase did not complete; market purchases were not started.'
            });

            refreshInventory();
            afterBankPods = inventoryPodSnapshot(request);
            afterBankQuantities = runeQuantitiesLocal();
            if (state.inventory.stale || afterBankPods.status !== 'known') return commandResult(operation, 'pod_capacity_unknown', {
                templateId, itemCount, targets: targetRows, bank: bankResult, podCapacity: afterBankPods,
                reason: 'Fresh inventory and pod telemetry are required after the bank transfers; market purchases were not started.'
            });
            const currentMapId = safeInteger((await Map.status())?.worldState?.currentMapId);
            const initialRemainingRequests = targetRows.map(row => ({
                type: row.templateId,
                quantity: Math.max(0, row.targetQuantity - (afterBankQuantities[String(row.templateId)] || 0) -
                    (state.bankInventoryKnown ? state.bankItems.filter(item => item.templateId === row.templateId)
                        .reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0) : 0))
            })).filter(row => row.quantity > 0);
            if (initialRemainingRequests.length && ![ALLISTERIA_BANK_ROUTE.marketMapId, ALLISTERIA_BANK_ROUTE.smithmagicMapId].includes(currentMapId)) {
                return commandResult(operation, 'market_route_blocked', {
                    templateId, itemCount, targets: targetRows, bank: bankResult,
                    podCapacityAfterBank: afterBankPods, currentMapId, remainingRequests: initialRemainingRequests,
                    reason: 'Bank transfers finished, but the current map is neither the confirmed market nor smithmagic map; purchases were not started.'
                });
            }
            if (initialRemainingRequests.length) {
                const marketTotalTimeoutMs = Math.min(55000, Math.max(5000,
                    safeInteger(request.marketTotalTimeoutMs ?? request.totalTimeoutMs ?? 55000) ?? 55000));
                const maxMarketPasses = 2;
                let remainingRequests = initialRemainingRequests;
                for (let pass = 1; pass <= maxMarketPasses && remainingRequests.length; pass += 1) {
                    marketResult = await runBuyRunesBatch(remainingRequests, {
                        ...request, smithmagicMapId,
                        totalTimeoutMs: marketTotalTimeoutMs,
                        marketMapId: ALLISTERIA_BANK_ROUTE.marketMapId,
                        exitCell: ALLISTERIA_BANK_ROUTE.smithmagicExitCell,
                        returnExitCell: ALLISTERIA_BANK_ROUTE.smithmagicReturnCell,
                        interactiveElementId: workCell.interactiveElementId,
                        interactiveCellId: workCell.interactiveCellId,
                        stayAtMarket: true, continueOnFailure: true
                    });
                    marketPasses.push({ pass, result: clone(marketResult) });
                    refreshInventory();
                    if (state.inventory.stale || state.pending || marketResult.status === 'market_close_unconfirmed' ||
                        marketResult.status === 'market_close_failed') break;
                    const liveQuantities = runeQuantitiesLocal();
                    const missingUnits = targetRows.reduce((sum, row) => {
                        const carried = liveQuantities[String(row.templateId)] || 0;
                        const banked = state.bankInventoryKnown ? state.bankItems.filter(item => item.templateId === row.templateId)
                            .reduce((quantity, item) => quantity + Math.max(0, safeInteger(item.quantity) ?? 0), 0) : 0;
                        return sum + Math.max(0, row.targetQuantity - carried - banked);
                    }, 0);
                    const missingPercent = totalRequestedStock > 0 ? missingUnits / totalRequestedStock : 0;
                    marketPasses[marketPasses.length - 1].missingUnitsAfter = missingUnits;
                    marketPasses[marketPasses.length - 1].missingPercentAfter = missingPercent;
                    if (missingUnits === 0 || missingPercent <= 0.2 || pass === maxMarketPasses) break;
                    const passMapId = currentMapIdFromCache();
                    if (passMapId !== ALLISTERIA_BANK_ROUTE.marketMapId || state.marketOpen) break;
                    remainingRequests = targetRows.map(row => {
                        const banked = state.bankInventoryKnown ? state.bankItems.filter(item => item.templateId === row.templateId)
                            .reduce((quantity, item) => quantity + Math.max(0, safeInteger(item.quantity) ?? 0), 0) : 0;
                        return {
                            type: row.templateId,
                            quantity: Math.max(0, row.targetQuantity - (liveQuantities[String(row.templateId)] || 0) - banked)
                        };
                    }).filter(row => row.quantity > 0);
                    pushHistory({ event: 'market_stock_retry', pass: pass + 1, missingUnits,
                        missingPercent, requestCount: remainingRequests.length });
                }
            }
        } finally {
            buyRunesRunning = false;
        }

        refreshInventory();
        const finalPodCapacity = inventoryPodSnapshot(request);
        const finalQuantities = runeQuantitiesLocal();
        const remaining = targetRows.map(row => {
            const currentQuantity = finalQuantities[String(row.templateId)] || 0;
            const bankQuantity = state.bankInventoryKnown ? state.bankItems.filter(item => item.templateId === row.templateId)
                .reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0) : 0;
            const carriedMissing = Math.max(0, row.targetQuantity - currentQuantity);
            const bankReserved = Math.min(carriedMissing, bankQuantity);
            return {
                templateId: row.templateId, name: row.name, targetQuantity: row.targetQuantity,
                currentQuantity, bankQuantity, bankReserved,
                missing: Math.max(0, carriedMissing - bankReserved)
            };
        }).filter(row => row.missing > 0 || row.bankReserved > 0);
        const uncoveredRemaining = remaining.filter(row => row.missing > 0);
        const marketTerminalFailure = marketResult && !['completed', 'partial'].includes(marketResult.status);
        const resultStatus = marketTerminalFailure ? marketResult.status : (uncoveredRemaining.length ? 'partial' : 'completed');
        const finalKamas = refreshKamas();
        return commandResult(operation, resultStatus, {
            templateId, itemCount, targetPercentOfMax, reservePerTier,
            planningBasis: 'the FM planner estimate from zero stats to target for every legal rune tier, scaled to itemCount plus one shared reserve per tier; fixed effects receive one restoration rune per item',
            itemPlans, targets: targetRows, totalRequestedStock,
            deposits: bankResult?.deposits || [], withdrawals: bankResult?.withdrawals || [],
            bank: bankResult, marketResult, marketPasses,
            startingKamas, finalKamas, kamasSpent: startingKamas - (finalKamas ?? startingKamas),
            startingPodCapacity: startingPods, podCapacityAfterBank: afterBankPods,
            finalPodCapacity,
            purchasedQuantity: targetRows.reduce((sum, row) => sum + Math.max(0,
                (finalQuantities[String(row.templateId)] || 0) - (afterBankQuantities[String(row.templateId)] || 0)), 0),
            missingPercent: totalRequestedStock > 0
                ? uncoveredRemaining.reduce((sum, row) => sum + row.missing, 0) / totalRequestedStock : 0,
            bankReservedQuantity: remaining.reduce((sum, row) => sum + row.bankReserved, 0),
            remaining, finalMapId: currentMapIdFromCache(),
            reason: uncoveredRemaining.length
                ? `Bank transfers and all planned market buys were attempted; ${uncoveredRemaining.reduce((sum, row) => sum + row.missing, 0)} rune units remain uncovered (${Math.round((uncoveredRemaining.reduce((sum, row) => sum + row.missing, 0) / Math.max(1, totalRequestedStock)) * 100)}% of target). A fresh market pass is attempted only when more than 20% is still uncovered.`
                : (remaining.some(row => row.bankReserved > 0)
                    ? 'Rune stock for the requested item count is ready across carried inventory and known bank reserve; banked reserve is left for pod-aware restocks. No smithmagic exchange or fusion was started.'
                    : 'Rune stock for the requested item count is ready. No smithmagic exchange or fusion was started.')
        });
    }

    function maybeFinishPending() {
        const pending = state.pending;
        if (!pending) return;
        if (['deposit_bank', 'withdraw_bank'].includes(pending.operation)) {
            if (pending.inventoryDeltaAmbiguous || !pending.storageMovementAckAt || !pending.inventoryDeltaObserved) return;
            pending.acknowledgedAt = Math.max(pending.storageMovementAckAt, pending.inventoryAckAt);
        }
        if (pending.operation === 'reply_bank_dialog' &&
            (!state.bankOpen || state.bankStorageListObservedAt === null ||
                state.bankStorageSessionId !== state.bankSessionId || state.bankStorageListObservedAt < pending.sentAt)) return;
        if (!pending.acknowledgedAt && pending.operation !== 'buy_rune') return;
        if (pending.operation === 'fuse_once' && !pending.craftResult) return;
        const serverRejected = pending.craftResult?.responseAccepted === false;
        const replacement = state.lastUidReplacement;
        let replacementObserved = pending.operation === 'fuse_once' &&
            !!pending.before?.belt && state.inventory.revision > (pending.before.inventoryRevision ?? -1) &&
            replacement?.templateId === pending.before.belt.templateId && replacement.oldUid === pending.before.belt.uid &&
            replacement.newUid !== replacement.oldUid &&
            state.inventory.items.some(item => item.uid === replacement.newUid && item.templateId === pending.before.belt.templateId);
        if (pending.operation === 'fuse_once' && pending.manual && !replacementObserved && pending.before?.belt &&
            state.inventory.revision > (pending.before.inventoryRevision ?? -1)) {
            const beforeUids = new Set(pending.before.targetItemUids || [pending.before.belt.uid]);
            const newCandidates = state.inventory.items.filter(item => item.templateId === pending.before.belt.templateId && !beforeUids.has(item.uid));
            if (newCandidates.length === 1) {
                const newItem = newCandidates[0];
                state.lastUidReplacement = {
                    templateId: newItem.templateId, oldUid: pending.before.belt.uid,
                    newUid: newItem.uid, observedAt: Date.now(), source: 'manual_inventory_delta'
                };
                state.selectedItemUid = newItem.uid;
                const candidates = state.inventory.items.filter(item => item.templateId === newItem.templateId && item.quantity > 0);
                state.target.instanceIndex = candidates.findIndex(item => item.uid === newItem.uid);
                replacementObserved = true;
            }
        }
        const manualFusionSettled = pending.operation === 'fuse_once' && pending.manual === true &&
            pending.craftResult?.responseAccepted === true;
        if (pending.operation === 'fuse_once' && !serverRejected && !replacementObserved && !manualFusionSettled) return;
        let purchaseResult = null;
        if (pending.operation === 'buy_rune') {
            const expected = pending.expectedPurchase;
            const currentQuantity = itemsForTemplate(expected.templateId).reduce((sum, item) => sum + item.quantity, 0);
            const currentKamas = refreshKamas();
            if (state.inventory.revision <= pending.before.inventoryRevision ||
                currentQuantity < pending.before.quantity + expected.quantity || pending.before.kamas === null ||
                currentKamas === null || currentKamas >= pending.before.kamas) return;
            const charged = pending.before.kamas - currentKamas;
            purchaseResult = charged === expected.totalPrice ? 'purchase_confirmed' : 'purchase_confirmation_mismatch';
            pending.acknowledgedAt ||= Date.now();
            pending.chargedKamas = charged;
            pending.inventoryQuantityAfter = currentQuantity;
            pending.kamasAfter = currentKamas;
        }
        let consumedRuneQuantities = {};
        if (pending.operation === 'fuse_once') {
            const after = currentFusionSnapshot();
            state.lastEvidence = compactFusionEvidence(pending.before, after, pending.craftResult, pending.sentAt);
            const classification = applyFusionClassification(state.lastEvidence, pending.craftResult);
            if (classification) state.lastOutcome = { ...(state.lastOutcome || {}), ...classification, status: 'classified_from_effect_delta' };
            const craftConfirmed = pending.craftResult?.responseAccepted === true || replacementObserved;
            const beforeRunes = pending.before?.runeQuantities || {};
            const afterRunes = after?.runeQuantities || {};
            const stagedRunes = pending.before?.exchangeItems || [];
            for (const templateId of Object.keys(RUNE_CATALOG).map(Number)) {
                const beforeQuantity = safeInteger(beforeRunes[templateId]) ?? 0;
                const afterQuantity = safeInteger(afterRunes[templateId]) ?? 0;
                let used = Math.max(0, beforeQuantity - afterQuantity);
                const stagedRows = stagedRunes.filter(item => safeInteger(item.templateId) === templateId &&
                    (safeInteger(item.quantity) ?? 0) > 0);
                if (pending.manual) {
                    if (!used && craftConfirmed && stagedRows.length === 1) used = 1;
                    used = Math.min(1, used);
                } else if (!used && craftConfirmed) {
                    used = Math.min(1, stagedRows.reduce((sum, item) => sum + (safeInteger(item.quantity) ?? 0), 0));
                }
                if (used > 0) consumedRuneQuantities[templateId] = used;
            }
            if (state.sessionBudget?.active) {
                for (const [templateIdText, used] of Object.entries(consumedRuneQuantities)) {
                    const templateId = Number(templateIdText);
                    if (!used) continue;
                    state.sessionBudget.consumedRunes[templateId] = (state.sessionBudget.consumedRunes[templateId] || 0) + used;
                    state.sessionBudget.ledger.push({
                        type: 'rune_consumed', templateId, name: RUNE_CATALOG[templateId].name,
                        quantity: used, beltUid: pending.before?.belt?.uid ?? null, at: Date.now()
                    });
                }
                persistSessionBudget();
            }
        }
        if (pending.operation === 'buy_rune' &&
            ['purchase_confirmed', 'purchase_confirmation_mismatch'].includes(purchaseResult)) {
            const expected = pending.expectedPurchase;
            const templateId = String(expected.templateId);
            const chargedKamas = safeInteger(pending.chargedKamas) ?? 0;
            const purchasedAt = safeInteger(pending.acknowledgedAt) ?? Date.now();
            recordServerRunePrice(expected.templateId, chargedKamas, expected.quantity, {
                marketQuantity: expected.marketQuantity, listingUid: expected.listingUid, boughtAt: purchasedAt
            });
            if (state.sessionBudget?.active) {
                state.sessionBudget.spentKamas += chargedKamas;
                state.sessionBudget.purchasedRunes[templateId] = (state.sessionBudget.purchasedRunes[templateId] || 0) + expected.quantity;
                state.sessionBudget.ledger.push({
                    type: 'rune_purchase', templateId: expected.templateId, name: RUNE_CATALOG[expected.templateId]?.name || null,
                    quantity: expected.quantity, marketQuantity: expected.marketQuantity,
                    unitPrice: chargedKamas / Math.max(1, expected.quantity), expectedUnitPrice: expected.price,
                    totalPrice: chargedKamas, expectedTotalPrice: expected.totalPrice, chargedKamas,
                    kamasAfter: pending.kamasAfter, purchaseResult, at: purchasedAt
                });
                persistSessionBudget();
            }
        }
        state.lastAcknowledgement = {
            operation: pending.operation, acknowledgedAt: pending.acknowledgedAt,
            result: ['open_belt', 'open_item'].includes(pending.operation) ? 'open_confirmed' :
                pending.operation === 'open_market' ? 'market_open_confirmed' :
                    pending.operation === 'open_zaapi' ? 'zaapi_list_confirmed' :
                        pending.operation === 'use_subway' ? 'map_arrival_confirmed' :
                            pending.operation === 'open_bank_dialog' ? 'bank_dialog_confirmed' :
                                    pending.operation === 'reply_bank_dialog' ? 'bank_exchange_confirmed' :
                                        pending.operation === 'withdraw_bank' ? 'bank_withdrawal_confirmed' :
                                            pending.operation === 'deposit_bank' ? 'bank_deposit_confirmed' :
                                        pending.operation === 'close' ? 'closed' :
                                            pending.operation === 'buy_rune' ? purchaseResult :
                                                ['put_item', 'put_rune', 'remove_item'].includes(pending.operation) ? 'item_movement_acknowledged' :
                                                    (pending.outcome || state.lastOutcome?.code || (pending.operation === 'fuse_once' ? (serverRejected ? 'server_rejected' : 'completed_unclassified') : 'acknowledged')),
            ...(pending.operation === 'open_belt' ? { evidence: 'ECK3|3;164' } : {}),
            ...(pending.operation === 'open_item' ? { evidence: `ECK3|3;${pending.expectedToolSkillId}` } : {}),
            ...(pending.operation === 'open_market' ? { evidence: 'ECK11|1,10,100;78;...' } : {}),
            ...(pending.operation === 'open_zaapi' ? { destinations: state.subwayDestinations.slice() } : {}),
            ...(pending.operation === 'reply_bank_dialog' ? { dialogQuestion: clone(state.bankQuestion), exchangeType: 5 } : {}),
            ...(['deposit_bank', 'withdraw_bank'].includes(pending.operation) ? {
                templateId: pending.expectedBankMovement.templateId,
                storageUid: pending.storageMovement?.uid ?? pending.expectedBankMovement.uid,
                inventoryUid: pending.expectedBankMovement.inventoryUid,
                quantity: pending.expectedBankMovement.quantity, storageQuantityAfter: pending.storageQuantityAfter,
                inventoryQuantityAfter: pending.inventoryQuantityAfter
            } : {}),
            ...(pending.operation === 'buy_rune' ? {
                templateId: pending.expectedPurchase.templateId, listingUid: pending.expectedPurchase.listingUid,
                quantity: pending.expectedPurchase.quantity, marketQuantity: pending.expectedPurchase.marketQuantity,
                price: pending.expectedPurchase.price, totalPrice: pending.expectedPurchase.totalPrice,
                chargedKamas: pending.chargedKamas, kamasAfter: pending.kamasAfter,
                inventoryQuantityAfter: pending.inventoryQuantityAfter
            } : {})
        };
        state.pending = null;
        if (pending.operation === 'fuse_once' && pending.manual) {
            const reconciledExchangeItems = {};
            for (const exchanged of pending.before?.exchangeItems || []) {
                const uid = safeInteger(exchanged.uid), templateId = safeInteger(exchanged.templateId);
                const quantity = safeInteger(exchanged.quantity) ?? 0;
                if (uid === null || templateId === null) continue;
                if (pending.before?.belt?.uid === uid && templateId === state.target.templateId) {
                    const replacementItem = replacementObserved && state.inventory.items.find(item =>
                        item.uid === replacement.newUid && item.templateId === state.target.templateId);
                    if (replacementItem) {
                        reconciledExchangeItems[String(replacementItem.uid)] = {
                            uid: replacementItem.uid, templateId: replacementItem.templateId, quantity: 1, acknowledgedAt: Date.now()
                        };
                    } else if (state.inventory.items.some(item => item.uid === uid && item.templateId === templateId)) {
                        reconciledExchangeItems[String(uid)] = { ...exchanged };
                    }
                    continue;
                }
                const remaining = Math.max(0, quantity - (consumedRuneQuantities[templateId] || 0));
                if (remaining > 0) reconciledExchangeItems[String(uid)] = { ...exchanged, quantity: remaining };
            }
            state.exchangeItems = reconciledExchangeItems;
            state.replacementWatch = null;
            state.runeFuseWindow = null;
            state.lastRuneFuseDelayMs = null;
        } else if (pending.operation === 'fuse_once' && replacementObserved) {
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
        const toolOpenMatch = String(packet?.raw || '').match(/^ECK3\|3;(\d+)$/);
        if (matchingAck(packet, ROUTES.openAck) && toolOpenMatch && packet.ok !== false) {
            const skillId = Number(toolOpenMatch[1]);
            const itemType = Object.entries(SMITHMAGIC_TOOL_SKILL_BY_ITEM_TYPE)
                .find(([, mappedSkillId]) => mappedSkillId === skillId)?.[0];
            state.exchangeOpen = true;
            state.exchangeOpenedAt = Date.now();
            state.smithMagicMapId ??= currentMapIdFromCache();
            state.reliquatEstimate = 0;
            state.reliquatConfidence = 'reset_on_exchange_open';
            state.lastWeightSnapshot = null;
            state.lastAcknowledgement = {
                operation: itemType === '10' ? 'open_belt' : 'open_item', acknowledgedAt: state.exchangeOpenedAt,
                result: 'open_confirmed', evidence: packet.raw, skillId, itemType: itemType === undefined ? null : Number(itemType)
            };
            if (state.pending?.operation === 'open_belt' && skillId === 164) {
                state.pending.acknowledgedAt = state.exchangeOpenedAt;
                maybeFinishPending();
            } else if (state.pending?.operation === 'open_item' && state.pending.expectedToolSkillId === skillId) {
                state.pending.acknowledgedAt = state.exchangeOpenedAt;
                maybeFinishPending();
            }
            pushHistory({ event: 'exchange_open_confirmed', evidence: packet.raw, skillId, itemType: itemType === undefined ? null : Number(itemType) });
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
        if (matchingAck(packet, ROUTES.openAck) && packet.ok !== false && String(packet.raw || '') === 'ECK5') {
            state.bankOpen = true;
            state.bankSessionId = (safeInteger(state.bankSessionId) ?? 0) + 1;
            state.bankOpenedAt = Date.now();
            state.bankDialogOpen = false;
            state.bankItems = [];
            state.bankStorageListObservedAt = null;
            state.bankStorageSessionId = null;
            state.bankRevision += 1;
            state.bankQuestion = null;
            if (state.pending?.operation === 'reply_bank_dialog') {
                state.pending.acknowledgedAt = Date.now();
                maybeFinishPending();
            }
            pushHistory({ event: 'bank_exchange_open_confirmed', evidence: 'ECK5' });
            return;
        }
        if (matchingAck(packet, ROUTES.closeAck) && packet.ok !== false) {
            const bankWasOpen = state.bankOpen;
            state.exchangeOpen = false;
            state.exchangeItems = {};
            state.runeFuseWindow = null;
            state.lastRuneFuseDelayMs = null;
            state.reliquatEstimate = 0;
            state.reliquatConfidence = 'reset_on_exchange_close';
            state.lastWeightSnapshot = null;
            state.marketOpen = false;
            state.bankOpen = false;
            state.bankDialogOpen = false;
            state.bankQuestion = null;
            if (bankWasOpen) {
                state.bankStorageListObservedAt = null;
                state.bankStorageSessionId = null;
                state.bankOpenedAt = null;
            }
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
        if (packet?.fromType === 'server' && packet.ok === false && ['deposit_bank', 'withdraw_bank'].includes(state.pending?.operation) &&
            matchingAck(packet, ROUTES.storageMovement)) {
            const rejected = state.pending;
            state.pending = null;
            state.lastAcknowledgement = { operation: rejected.operation, result: 'server_rejected', acknowledgedAt: Date.now() };
            settlePendingAckWaiters(rejected.operation, state.lastAcknowledgement);
            pushHistory({ event: rejected.operation === 'deposit_bank' ? 'bank_deposit_rejected' : 'bank_withdrawal_rejected' });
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
        if (packet?.fromType === 'server' && packet.ok !== false &&
            matchingAck(packet, ROUTES.marketItemsMovement)) {
            const listingUid = safeInteger(packet.listingUid);
            const timedOutEarlierPurchase = state.unresolvedMarketPurchases.find(purchase =>
                purchase.listingUid === listingUid && purchase.lateAckObservedAt === undefined &&
                (!state.pending || (state.pending.operation === 'buy_rune' && state.pending.sentAt > purchase.sentAt)));
            if (timedOutEarlierPurchase) {
                timedOutEarlierPurchase.lateAckObservedAt = Date.now();
                timedOutEarlierPurchase.status = 'late_ack_observed';
                return;
            }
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
        state.replacementWatch = null;
        state.lastUidReplacement = null;
        state.lastEvidence = null;
        state.lastOutcome = null;
        state.lastCraftPacket = null;
        const before = currentFusionSnapshotLocal();
        state.pending = {
            operation: 'fuse_once', manual: true, before, sentAt: Date.now(),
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
                const activeBudgetId = state.itemUpBudget?.identityLockActive !== false &&
                    state.itemUpBudget?.templateId === item.templateId &&
                    safeInteger(state.itemUpBudget.lastTargetUid) === item.uid
                    ? state.itemUpBudget.itemBudgetId : null;
                if (activeBudgetId) recordItemUpBudgetIdentity(item.templateId, activeBudgetId, item, 'same_uid_item_change');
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
                    const activeBudget = state.itemUpBudget;
                    const oldTargetUid = safeInteger(activeBudget?.lastTargetUid);
                    const fingerprint = itemIdentityFingerprint(item);
                    const oldTargetStillKnown = oldTargetUid !== null && (
                        state.inventory.items.some(current => current.uid === oldTargetUid && current.templateId === item.templateId) ||
                        state.exchangeItems[String(oldTargetUid)]?.templateId === item.templateId
                    );
                    const fingerprintMatches = fingerprint && activeBudget?.templateId === item.templateId &&
                        activeBudget.lastTargetFingerprint === fingerprint;
                    const uniqueInventoryMatch = state.inventory.items.filter(current => current.templateId === item.templateId &&
                        itemIdentityFingerprint(current) === fingerprint).length === 1;
                    if (!state.replacementWatch && oldTargetUid !== null && oldTargetUid !== item.uid &&
                        !oldTargetStillKnown && fingerprintMatches && uniqueInventoryMatch) {
                        recordItemUpBudgetIdentity(item.templateId, activeBudget.itemBudgetId, item, 'unique_item_add_fingerprint_match');
                    }
                }
            }
            if (state.replacementWatch && replacementCandidates.length === 1) {
                const item = replacementCandidates[0];
                state.selectedItemUid = item.uid;
                state.lastUidReplacement = { templateId: state.target.templateId, oldUid: state.replacementWatch.oldUid, newUid: item.uid, observedAt: Date.now() };
                if (state.replacementWatch.itemBudgetId) {
                    recordItemUpBudgetIdentity(state.target.templateId, state.replacementWatch.itemBudgetId,
                        item, `item_${routeName.split('.')[1].toLowerCase()}_uid_replacement`);
                }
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
                state.replacementWatch = {
                    oldUid: removed.uid, templateId: removed.templateId,
                    itemBudgetId: state.itemUpBudget?.templateId === removed.templateId &&
                        safeInteger(state.itemUpBudget.lastTargetUid) === removed.uid
                        ? state.itemUpBudget.itemBudgetId : null,
                    before: currentFusionSnapshotLocal(), startedAt: Date.now()
                };
                state.selectedItemUid = null;
            }
            state.inventory.items.splice(index, 1);
        } else if (routeName === 'Items.onQuantity') {
            const uid = retroPacketInteger(packet, 'uid', 0), quantity = retroPacketInteger(packet, 'quantity', 1);
            const item = state.inventory.items.find(current => current.uid === uid);
            if (!item || quantity === null) { state.inventory.stale = true; return; }
            if (quantity <= 0) {
                if (state.selectedItemUid === item.uid && item.templateId === state.target.templateId) {
                    state.replacementWatch = {
                        oldUid: item.uid, templateId: item.templateId,
                        itemBudgetId: state.itemUpBudget?.templateId === item.templateId &&
                            safeInteger(state.itemUpBudget.lastTargetUid) === item.uid
                            ? state.itemUpBudget.itemBudgetId : null,
                        before: currentFusionSnapshotLocal(), startedAt: Date.now()
                    };
                    state.selectedItemUid = null;
                }
                state.inventory.items = state.inventory.items.filter(current => current.uid !== uid);
            } else item.quantity = quantity;
            if (quantity > 0 && state.itemUpBudget?.templateId === item.templateId &&
                safeInteger(state.itemUpBudget.lastTargetUid) === uid) {
                recordItemUpBudgetIdentity(item.templateId, state.itemUpBudget.itemBudgetId, item, 'same_uid_item_quantity');
            }
        } else if (routeName === 'Items.onMovement') {
            const uid = retroPacketInteger(packet, 'uid', 0), position = retroPacketInteger(packet, 'position', 1) ?? -1;
            const item = state.inventory.items.find(current => current.uid === uid);
            if (!item) { state.inventory.stale = true; return; }
            item.position = position;
            if (state.itemUpBudget?.templateId === item.templateId && safeInteger(state.itemUpBudget.lastTargetUid) === uid) {
                recordItemUpBudgetIdentity(item.templateId, state.itemUpBudget.itemBudgetId, item, 'same_uid_item_movement');
            }
        }
        state.inventory.revision += 1;
        state.inventory.lastMutation = { route: routeName, observedAt: Date.now() };
        if (['deposit_bank', 'withdraw_bank'].includes(state.pending?.operation) &&
            state.pending.expectedBankMovement?.templateId !== undefined) {
            const expected = state.pending.expectedBankMovement;
            const currentQuantity = state.inventory.items.filter(item => item.templateId === expected.templateId)
                .reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0);
            const delta = currentQuantity - expected.inventoryQuantityBefore;
            const expectedDelta = expected.sign === '+' ? -expected.quantity : expected.quantity;
            if (delta === expectedDelta && state.inventory.revision > expected.inventoryRevision) {
                state.pending.inventoryDeltaObserved = true;
                state.pending.inventoryQuantityAfter = currentQuantity;
                state.pending.inventoryAckAt = Date.now();
            } else if ((expected.sign === '+' && delta < expectedDelta) || (expected.sign !== '+' && delta > expectedDelta)) {
                state.pending.inventoryDeltaAmbiguous = true;
            }
        }
        if (replacementEvidence) {
            state.lastEvidence = compactFusionEvidence(replacementEvidence.before, currentFusionSnapshotLocal(), replacementEvidence.outcome, replacementEvidence.startedAt);
            if (state.lastOutcome?.observedAt && state.lastEvidence.startedAt !== null && state.lastOutcome.observedAt >= state.lastEvidence.startedAt) {
                const classification = applyFusionClassification(state.lastEvidence, state.lastOutcome);
                if (classification) state.lastOutcome = { ...(state.lastOutcome || {}), ...classification, status: 'classified_from_effect_delta' };
            }
        }
        if (['fuse_once', 'buy_rune', 'deposit_bank', 'withdraw_bank'].includes(state.pending?.operation)) maybeFinishPending();
        if (oldSelected && !selectedTargetItemLocal() && !state.replacementWatch) state.selectedItemUid = null;
        pushHistory({ event: 'inventory_mutation', route: routeName, revision: state.inventory.revision });
    }

    function observeSmithmagicTool(packet) {
        if (packet?.fromType !== 'client' || packet.manager !== 'GameActions' || packet.handler !== 'onActions' ||
            safeInteger(packet.actionCode) !== 500) return;
        const skillId = safeInteger(packet.skillId);
        const mappedItemType = Object.entries(SMITHMAGIC_TOOL_SKILL_BY_ITEM_TYPE)
            .find(([, mappedSkillId]) => mappedSkillId === skillId)?.[0];
        if (mappedItemType === undefined) return;
        const itemType = Number(mappedItemType);
        const interactiveElementId = safeInteger(packet.interactiveElementId);
        if (interactiveElementId === null || interactiveElementId < 0) return;
        const mapId = currentMapIdFromCache();
        const world = cachedWorldState();
        const position = world?.retro?.position ?? world?.character?.position;
        const cellId = position && position.mapId === mapId && position.stale !== true ? safeInteger(position.cellId) : null;
        state.lastSmithmagicTool = {
            interactiveElementId, skillId, itemType, itemTypeSource: 'confirmed_skill_map',
            mapId, cellId, workCellId: cellId, observedAt: Date.now()
        };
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

    function observeBankState(packet) {
        if (packet?.fromType !== 'server') return;
            if (matchingAck(packet, ROUTES.exchangeList) && state.bankOpen) {
                const items = retroStorageSnapshotItems(packet);
                if (!items) {
                    state.bankItems = [];
                    state.bankInventoryKnown = false;
                    state.bankInventoryObservedAt = null;
                    state.bankStorageListObservedAt = null;
                    state.bankStorageSessionId = null;
                    return;
                }
                state.bankItems = items;
                state.bankInventoryKnown = true;
                state.bankInventoryObservedAt = Date.now();
                state.bankStorageListObservedAt = Date.now();
                state.bankStorageSessionId = state.bankSessionId;
                state.bankRevision += 1;
            if (state.pending?.operation === 'reply_bank_dialog') maybeFinishPending();
            return;
        }
        if (!matchingAck(packet, ROUTES.storageMovement)) return;
        const movement = storageMovementData(packet);
        if (!movement) return;
        const key = String(movement.uid);
        const index = state.bankItems.findIndex(item => item.uid === movement.uid);
        if (movement.quantity <= 0) {
            if (index >= 0) state.bankItems.splice(index, 1);
        } else {
            const item = {
                uid: movement.uid, templateId: movement.templateId, quantity: movement.quantity,
                position: -1, stats: movement.stats, name: RUNE_CATALOG[movement.templateId]?.name || null, type: 78
            };
            if (index >= 0) state.bankItems[index] = item;
            else state.bankItems.push(item);
        }
        state.bankRevision += 1;
        state.bankStorageListObservedAt = Date.now();
        state.bankStorageSessionId = state.bankSessionId;
        if (state.bankInventoryKnown) state.bankInventoryObservedAt = state.bankStorageListObservedAt;
        if (['deposit_bank', 'withdraw_bank'].includes(state.pending?.operation)) {
            const expected = state.pending.expectedBankMovement;
            const totalAfter = state.bankItems.filter(item => item.templateId === expected?.templateId)
                .reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0);
            const expectedTotalAfter = expected?.storageQuantityBefore + (expected?.sign === '+' ? expected.quantity : -expected?.quantity);
            const uidMatches = expected?.sign === '+' || movement.uid === expected?.uid;
            if (expected && uidMatches && movement.templateId === expected.templateId && totalAfter === expectedTotalAfter) {
                state.pending.storageMovementAckAt = Date.now();
                state.pending.storageQuantityAfter = movement.quantity;
                state.pending.storageMovement = clone(movement);
                state.pending.acknowledgedAt = state.pending.storageMovementAckAt;
                maybeFinishPending();
            }
        }
    }

    function observeDialogAndSubway(packet) {
        if (!packet || packet.fromType !== 'server') return;
        if (matchingAck(packet, ROUTES.dialogOpenAck) && String(packet.raw || '') === 'DCK-6') {
            state.bankDialogOpen = true;
            state.bankQuestion = null;
            if (state.pending?.operation === 'open_bank_dialog') {
                state.pending.acknowledgedAt = Date.now();
                maybeFinishPending();
            }
            return;
        }
        if (matchingAck(packet, ROUTES.dialogQuestion)) {
            const question = dialogQuestionData(packet);
            if (question) state.bankQuestion = { ...question, observedAt: Date.now() };
            return;
        }
        if (matchingAck(packet, ROUTES.subwayList)) {
            state.subwayDestinations = subwayDestinationIds(packet);
            if (state.pending?.operation === 'open_zaapi') {
                state.pending.acknowledgedAt = Date.now();
                maybeFinishPending();
            }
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
            if (packet?.type === 'disconnected' || packet?.mappedType === 'disconnected' || packet?.disconnected === true) {
                state.inventoryWeightStale = true;
            }
            if (packet?.fromType === 'server' && packet.manager === 'Account' && packet.handler === 'onCharacterSelected') {
                const seeded = resetForCharacterSelection(packet);
                pushHistory({ event: 'character_selected_inventory', parsed: seeded });
            }
            if (packet?.fromType === 'server' && `${packet.manager || ''}.${packet.handler || ''}` === ROUTES.inventoryWeight) {
                const rawCurrent = safeInteger(packet.currentValue ?? packet.current);
                const rawMax = safeInteger(packet.maxValue ?? packet.max);
                const current = rawCurrent !== null && rawCurrent >= 0 ? rawCurrent : null;
                const max = rawMax !== null && rawMax > 0 ? rawMax : null;
                const observedAt = Date.now();
                state.inventoryWeight = {
                    current, max, currentValue: current, maxValue: max,
                    reportedValues: Array.isArray(packet.reportedValues) ? clone(packet.reportedValues) : null,
                    raw: typeof packet.raw === 'string' ? packet.raw : null,
                    observedAt
                };
                state.inventoryWeightObservedAt = observedAt;
                state.inventoryWeightStale = current === null || max === null;
            }
            observeSmithmagicTool(packet);
            observeManualFusionRequest(packet);
            applyItemMutation(packet);
            observeMarketState(packet);
            observeBankState(packet);
            observeDialogAndSubway(packet);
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

    function patternBand(value, thresholds, labels) {
        for (let index = 0; index < thresholds.length; index++) {
            if (value < thresholds[index]) return labels[index];
        }
        return labels[labels.length - 1];
    }

    function strategyPatternContext({ current, goal, maximum, itemWeight, effectWeight, runeWeight, reliquat }) {
        const statRatio = maximum > 0 ? Math.max(0, current) / maximum : 0;
        const targetBand = maximum > 0 ? Math.ceil(goal / maximum * 100) : 100;
        const loadRatio = itemWeight / Math.max(1, runeWeight);
        const reliquatRatio = reliquat / Math.max(1, runeWeight);
        return {
            targetBand,
            valueBand: patternBand(statRatio, [0.5, 0.8, 0.95], ['low', 'mid', 'high', 'near_max']),
            itemLoadBand: patternBand(loadRatio, [5, 20, 60], ['light', 'moderate', 'heavy', 'extreme']),
            reliquatBand: reliquatRatio >= 1 ? 'covers_rune' : reliquatRatio >= 0.25 ? 'partial' : 'none',
            effectWeightPerPoint: Number(effectWeight.toFixed(4)),
            runeWeight: Number(runeWeight.toFixed(4))
        };
    }

    function strategyPatternKeys(templateId, effectId, runeTemplateId, context, protocolVersion = 'unknown') {
        protocolVersion = String(protocolVersion || 'unknown');
        const suffix = [protocolVersion, STRATEGY_WEIGHT_PROFILE_VERSION, effectId, runeTemplateId,
            context.targetBand, context.valueBand, context.itemLoadBand, context.reliquatBand,
            context.effectWeightPerPoint, context.runeWeight].join('|');
        return {
            profession: `smithmagic|${suffix}`,
            item: `smithmagic|item:${templateId}|${suffix}`
        };
    }

    function strategyPatternEvidence(templateId, effectId, runeTemplateId, context, requestedScope = 'profession', protocolVersion = 'unknown') {
        const keys = strategyPatternKeys(templateId, effectId, runeTemplateId, context, protocolVersion);
        const itemPattern = strategyPatternStore.patterns[keys.item] || null;
        const professionPattern = strategyPatternStore.patterns[keys.profession] || null;
        const itemConfirmed = patternIsConfirmed(itemPattern);
        const professionConfirmed = patternIsConfirmed(professionPattern);
        const selected = requestedScope === 'item' && itemConfirmed ? itemPattern : professionConfirmed ? professionPattern :
            (requestedScope === 'item' && itemPattern ? itemPattern : professionPattern);
        if (!selected) return { status: 'unseen', sourceScope: null, runCount: 0, attemptCount: 0, selectionMultiplier: 1, keys };

        const attemptCount = Math.max(0, safeInteger(selected.attemptCount) ?? 0);
        const runCount = Math.max(0, safeInteger(selected.runCount) ?? 0);
        const outcomes = selected.outcomes || {};
        const rate = name => attemptCount ? (Math.max(0, safeInteger(outcomes[name]) ?? 0) / attemptCount) : 0;
        const progressRate = attemptCount ? selected.targetProgressAttempts / attemptCount : 0;
        const collateralRatio = selected.targetGainWeight > 0
            ? selected.collateralLossWeight / selected.targetGainWeight
            : selected.collateralLossWeight > 0 ? 2 : 0;
        const meanUnitCost = selected.costSamples > 0 ? selected.unitCostKamas / selected.costSamples : null;
        const costPenalty = meanUnitCost === null ? 0 : Math.min(0.5, meanUnitCost / MAX_RUNE_UNIT_PRICE * 0.5);
        const meanRuneWeight = attemptCount ? selected.runeWeightTotal / attemptCount : Math.max(1, context.runeWeight);
        const meanNetWeightDelta = attemptCount ? selected.netWeightDelta / attemptCount : 0;
        const meanReliquatDelta = attemptCount ? selected.reliquatDelta / attemptCount : 0;
        const netWeightPenalty = meanNetWeightDelta < 0
            ? Math.min(0.75, (-meanNetWeightDelta / Math.max(1, meanRuneWeight)) * 0.25) : 0;
        const netWeightBonus = meanNetWeightDelta > 0
            ? Math.min(0.25, (meanNetWeightDelta / Math.max(1, meanRuneWeight)) * 0.1) : 0;
        const reliquatBonus = meanReliquatDelta > 0
            ? Math.min(0.25, (meanReliquatDelta / Math.max(1, meanRuneWeight)) * 0.1) : 0;
        const rawMultiplier = 1 + rate('EC') * 1.5 + Math.min(1.5, collateralRatio) * 0.5 +
            netWeightPenalty + costPenalty - progressRate * 0.4 - netWeightBonus - reliquatBonus;
        const selectionMultiplier = patternIsConfirmed(selected)
            ? Math.max(0.6, Math.min(3, rawMultiplier)) : 1;
        return {
            status: patternIsConfirmed(selected) ? 'confirmed' : 'collecting',
            sourceScope: selected.scope,
            runCount, attemptCount,
            outcomes: clone(outcomes),
            targetProgressRate: progressRate,
            collateralLossRatio: collateralRatio,
            meanNetWeightDelta,
            meanReliquatDelta,
            meanUnitCostKamas: meanUnitCost,
            selectionMultiplier,
            keys
        };
    }

    function effectPlans(item, options = {}) {
        const currentValues = parseCurrentStats(item?.stats || '');
        const weightModel = itemWeightModel(item);
        const templateById = {};
        for (const effect of targetTemplateEffects()) templateById[effect.effectId] = effect;
        const runesAvailable = runeQuantities();
        for (const exchanged of Object.values(state.exchangeItems)) {
            if (!RUNE_CATALOG[exchanged.templateId]) continue;
            runesAvailable[exchanged.templateId] = (runesAvailable[exchanged.templateId] || 0) + Math.max(0, safeInteger(exchanged.quantity) ?? 0);
        }
        const targetPercentOfMax = safeInteger(state.target.targetPercentOfMax) ?? DEFAULT_TARGET_PERCENT_OF_MAX;
        const excludedRunes = options.excludedRunes || {};
        const reliquatEstimate = Math.max(0, Number(state.reliquatEstimate) || 0);
        const mappingStatus = getMappingInfo()?.protocolStatus;
        const patternProtocolVersion = mappingStatus?.mappingVersion ?? mappingStatus?.runtimeVersion ?? 'unknown';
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
            // Read from this fresh replacement UID. An absent catalog effect
            // is zero; a configured item-template alias (e.g. live 0x70 for
            // catalog 0x79) supplies the semantic value without global aliasing.
            const currentResolution = resolveCurrentEffect(item?.templateId, currentValues, effectId);
            const current = currentResolution.value;
            const goal = Math.max(natural.min, Math.ceil(natural.max * targetPercentOfMax / 100));
            const itemLevel = safeInteger(item?.level) ?? safeInteger(state.target.level) ?? 0;
            const tierReferenceValue = Math.max(current, itemLevel);
            const weightPerPoint = state.target.effectWeightOverrides?.[effectId] ?? verified.weightPerPoint ?? EFFECT_WEIGHT_PER_POINT[effectId];
            const excludedForEffect = new Set((excludedRunes[effectId] || []).map(safeInteger).filter(Number.isSafeInteger));
            const legalRunes = verified.runes.filter(rune => current + rune.value <= natural.max)
                .map(rune => {
                    let estimatedUnitsNeeded = 0, projected = current;
                    while (projected < goal && projected + rune.value <= natural.max) {
                        estimatedUnitsNeeded += 1;
                        projected += rune.value;
                    }
                    const available = runesAvailable[rune.templateId] || 0;
                    const stockUpTarget = strategyStockUpTarget(estimatedUnitsNeeded);
                    const stockStatus = estimatedUnitsNeeded === 0 ? 'not_needed' :
                        available === 0 ? 'out_of_stock' :
                            available < stockUpTarget ? 'low_stock' : 'sufficient';
                    const catalogRune = RUNE_CATALOG[rune.templateId];
                    const runeWeight = state.target.runeWeightOverrides?.[rune.templateId] ??
                        (Number.isFinite(rune.weight) ? rune.weight : catalogRune?.weight);
                    const weightKnown = Number.isFinite(runeWeight) && Number.isFinite(weightPerPoint) && weightModel.coverage === 'complete';
                    const statWeightGain = Number.isFinite(weightPerPoint)
                        ? Math.min(rune.value, Math.max(0, goal - current)) * weightPerPoint : null;
                    const switchAt = rune.value * 20;
                    const effectiveItemWeight = Math.max(0, weightModel.knownWeight - reliquatEstimate);
                    const effectiveRuneWeight = weightKnown ? Math.max(0, runeWeight - reliquatEstimate) : null;
                    const difficultyScore = weightKnown
                        ? (effectiveRuneWeight === 0 ? 0 :
                            (effectiveItemWeight / Math.max(1, effectiveRuneWeight)) + effectiveRuneWeight) +
                        (tierReferenceValue / Math.max(1, switchAt))
                        : null;
                    const patternContext = weightKnown ? strategyPatternContext({
                        current, goal, maximum: natural.max, itemWeight: weightModel.knownWeight,
                        effectWeight: weightPerPoint, runeWeight, reliquat: reliquatEstimate
                    }) : null;
                    const patternEvidence = patternContext
                        ? strategyPatternEvidence(state.target.templateId, effectId, rune.templateId, patternContext,
                            options.patternScope ?? state.target.patternScope ?? 'profession', patternProtocolVersion)
                        : { status: 'unavailable', sourceScope: null, runCount: 0, attemptCount: 0, selectionMultiplier: 1 };
                    const strategyDifficultyScore = Number.isFinite(difficultyScore)
                        ? difficultyScore * patternEvidence.selectionMultiplier : null;
                    const priceQuote = lastBoughtRunePrice(rune.templateId);
                    return {
                        ...rune, available, estimatedUnitsNeeded, stockUpTarget,
                        stockUpQuantity: Math.max(0, stockUpTarget - available), stockStatus,
                        runeUnitPriceKamas: priceQuote.unitPriceKamas,
                        runeUnitPriceSource: priceQuote.source,
                        estimatedRuneCostKamas: estimatedUnitsNeeded * priceQuote.unitPriceKamas,
                        weight: Number.isFinite(runeWeight) ? runeWeight : null,
                        weightStatus: weightKnown ? 'known' : 'unresolved',
                        statWeightGain, itemWeightKnown: weightModel.knownWeight,
                        itemWeightCoverage: weightModel.coverage,
                        reliquatEstimate, switchAt, tierReferenceValue, difficultyScore,
                        strategyDifficultyScore, patternContext, patternEvidence,
                        patternKeys: patternContext ? strategyPatternKeys(state.target.templateId, effectId, rune.templateId, patternContext, patternProtocolVersion) : null,
                        excludedForNoProgress: excludedForEffect.has(safeInteger(rune.templateId))
                    };
                });
            const selectableRunes = legalRunes.filter(rune => rune.weightStatus === 'known' && !rune.excludedForNoProgress);
            selectableRunes.sort((a, b) => a.strategyDifficultyScore - b.strategyDifficultyScore ||
                Number(b.available > 0) - Number(a.available > 0) || a.weight - b.weight || b.value - a.value);
            const unresolvedWeight = current < goal && legalRunes.length > 0 &&
                (weightModel.coverage !== 'complete' || legalRunes.some(rune => rune.weightStatus === 'unresolved'));
            const nextRune = current < goal && !unresolvedWeight && selectableRunes.length ? selectableRunes[0] : null;
            const excludedAllRunes = current < goal && legalRunes.length > 0 && !selectableRunes.length &&
                legalRunes.every(rune => rune.weightStatus === 'known' && rune.excludedForNoProgress);
            plans.push({
                effectId: `0x${effectId}`, name: verified.name, min: natural.min, max: natural.max, goal, current,
                sourceEffectId: currentResolution.sourceEffectId ? `0x${currentResolution.sourceEffectId}` : null,
                currentAbsent: currentResolution.absent,
                weightPerPoint: Number.isFinite(weightPerPoint) ? weightPerPoint : null,
                weightBlockerReason: unresolvedWeight
                    ? weightModel.coverage !== 'complete'
                        ? `The item has unweighted live effects: ${weightModel.unknownEffectIds.join(', ')}.`
                        : 'At least one legal rune tier has no confirmed weight.'
                    : null,
                status: current >= goal ? 'at_target' : nextRune ? 'below_target' :
                    unresolvedWeight ? 'weight_unresolved' : excludedAllRunes ? 'stagnant' : 'no_legal_increment',
                nextRune: nextRune ? {
                    templateId: nextRune.templateId, name: nextRune.name,
                    value: nextRune.value, available: nextRune.available,
                    weight: nextRune.weight, weightStatus: nextRune.weightStatus,
                    switchAt: nextRune.switchAt, tierReferenceValue: nextRune.tierReferenceValue,
                    difficultyScore: nextRune.difficultyScore, strategyDifficultyScore: nextRune.strategyDifficultyScore,
                    patternContext: nextRune.patternContext, patternEvidence: nextRune.patternEvidence,
                    patternKeys: nextRune.patternKeys,
                    tierRecommendation: nextRune.tierReferenceValue <= nextRune.switchAt ? 'within_value_threshold' : 'small_rune_fallback_above_threshold',
                    estimatedUnitsNeeded: nextRune.estimatedUnitsNeeded,
                    stockUpTarget: nextRune.stockUpTarget,
                    stockUpQuantity: nextRune.stockUpQuantity,
                    stockStatus: nextRune.stockStatus
                } : null,
                runeChoices: legalRunes.map(rune => ({
                    templateId: rune.templateId, name: rune.name, value: rune.value, available: rune.available,
                    weight: rune.weight, weightStatus: rune.weightStatus,
                    switchAt: rune.switchAt, tierReferenceValue: rune.tierReferenceValue,
                    difficultyScore: rune.difficultyScore, strategyDifficultyScore: rune.strategyDifficultyScore,
                    patternContext: rune.patternContext, patternEvidence: rune.patternEvidence, patternKeys: rune.patternKeys,
                    tierRecommendation: rune.tierReferenceValue <= rune.switchAt ? 'within_switch_threshold' : 'below_switch_threshold',
                    excludedForNoProgress: rune.excludedForNoProgress,
                    estimatedUnitsNeeded: rune.estimatedUnitsNeeded, stockUpTarget: rune.stockUpTarget,
                    stockUpQuantity: rune.stockUpQuantity, stockStatus: rune.stockStatus
                }))
            });
        }
        return { plans, weightModel, reliquatEstimate, reliquatConfidence: state.reliquatConfidence };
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

    function evaluateInventoryCriterion(values, criterion, templateId = state.target.templateId) {
        const observed = criterion.effectIds.map(effectId => {
            const resolved = resolveCurrentEffect(templateId, values, effectId);
            return resolved.absent ? null : { effectId: `0x${effectId}`, sourceEffectId: `0x${resolved.sourceEffectId}`, value: resolved.value };
        }).filter(Boolean);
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
            const results = criteria.map(criterion => evaluateInventoryCriterion(parseCurrentStats(item.stats), criterion, item.templateId));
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
            nextAction: best && matches.length && !ambiguousBest && SMITHMAGIC_ITEM_TYPES.has(best.typeId)
                ? { operation: 'set_target', templateId: best.templateId, instanceIndex: best.instanceIndex }
                : null,
            ambiguity: criteria.some(criterion => criterion.semanticMapping === 'unresolved') ? 'Some effect IDs have unresolved names; returned values stay identified by raw effect ID.' : null
        });
    }

    function planResult(options = {}) {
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
        const effectPlan = effectPlans(targetItem, options);
        const effects = effectPlan.plans;
        const eligible = effects.filter(effect => effect.status === 'below_target' && effect.nextRune);
        eligible.sort((a, b) => {
            const aPriority = state.target.effectPriorities?.[normalizeEffectId(a.effectId)] ?? 1;
            const bPriority = state.target.effectPriorities?.[normalizeEffectId(b.effectId)] ?? 1;
            const aDeficit = (aPriority * (a.goal - a.current) / Math.max(1, a.max)) /
                (1 + Math.max(0, a.nextRune.strategyDifficultyScore ?? a.nextRune.difficultyScore ?? 0) / WEIGHT_SCORE_NORMALIZER);
            const bDeficit = (bPriority * (b.goal - b.current) / Math.max(1, b.max)) /
                (1 + Math.max(0, b.nextRune.strategyDifficultyScore ?? b.nextRune.difficultyScore ?? 0) / WEIGHT_SCORE_NORMALIZER);
            return bDeficit - aDeficit;
        });
        const blockers = effects.filter(effect => effect.status === 'unresolved');
        const weightBlockers = effects.filter(effect => effect.status === 'weight_unresolved');
        const stagnantEffects = effects.filter(effect => effect.status === 'stagnant');
        const targetPercentOfMax = safeInteger(state.target.targetPercentOfMax) ?? DEFAULT_TARGET_PERCENT_OF_MAX;
        let nextAction = null;
        if (eligible.length) {
            const effect = eligible[0];
            const hasRune = effect.nextRune.available > 0;
            const restock = ['low_stock', 'out_of_stock'].includes(effect.nextRune.stockStatus);
            nextAction = {
                command: restock ? 'buy_runes' : hasRune ? 'put_rune' : 'buy_runes', templateId: effect.nextRune.templateId,
                effectId: effect.effectId, effectName: effect.name, quantity: 1,
                stockStatus: effect.nextRune.stockStatus,
                runeWeight: effect.nextRune.weight,
                itemWeight: effectPlan.weightModel.knownWeight,
                itemWeightCoverage: effectPlan.weightModel.coverage,
                reliquatEstimate: effectPlan.reliquatEstimate,
                difficultyScore: effect.nextRune.difficultyScore,
                strategyDifficultyScore: effect.nextRune.strategyDifficultyScore,
                patternEvidence: effect.nextRune.patternEvidence,
                tierRecommendation: effect.nextRune.tierRecommendation,
                estimatedUnitsNeeded: effect.nextRune.estimatedUnitsNeeded,
                stockUpTarget: effect.nextRune.stockUpTarget,
                stockUpQuantity: effect.nextRune.stockUpQuantity,
                reason: restock
                    ? `${effect.nextRune.stockStatus === 'out_of_stock' ? 'No current stack' : 'Current stack is below the planned stock level'} for ${effect.nextRune.name}; stock up ${effect.nextRune.stockUpQuantity} additional units for the projected legal increments plus reserve, under the hard ${MAX_RUNE_UNIT_PRICE}-kamas unit cap and active session cash cap.`
                    : `Use one held ${effect.nextRune.name} that stays within this item's natural maximum; replan from the server result.`
            };
        } else if (blockers.length) {
            nextAction = { command: 'set_target', reason: 'Confirm unresolved Retro effect names before recommending runes.' };
        } else if (weightBlockers.length) {
            nextAction = { command: 'weight_profile', reason: `Supply or confirm Retro weights for ${weightBlockers.map(effect => effect.effectId).join(', ')} before planning those lines.` };
        } else if (stagnantEffects.length) {
            nextAction = { command: 'review_stagnation', reason: `No alternate legal rune tier remains after repeated no-progress attempts for ${stagnantEffects.map(effect => effect.effectId).join(', ')}.` };
        } else if (effects.some(effect => effect.status === 'no_legal_increment')) {
            nextAction = { command: 'status', reason: 'No verified rune increment can improve the remaining effect without exceeding its natural item maximum.' };
        } else {
            nextAction = { command: 'status', reason: `All confirmed target effects meet the ${targetPercentOfMax}% catalog maximum target.` };
        }
        return {
            status: (blockers.length || weightBlockers.length || stagnantEffects.length) ? 'partial' : 'ready',
            targetItem: { templateId: targetItem.templateId, uid: targetItem.uid, name: state.target.name, type: state.target.type, level: targetItem.level ?? state.target.level },
            targetPercentOfMax,
            effects,
            unresolvedEffectIds: blockers.map(effect => effect.effectId),
            weightBlockers: weightBlockers.map(effect => effect.effectId),
            stagnantEffects: stagnantEffects.map(effect => effect.effectId),
            itemWeight: effectPlan.weightModel,
            reliquatEstimate: effectPlan.reliquatEstimate,
            reliquatConfidence: effectPlan.reliquatConfidence,
            nextAction,
            writeAuthorization: nextAction.command === 'buy_runes' ? routeStatus('buy_rune') :
                ['put_rune', 'put_item', 'remove_item', 'fuse_once', 'close', 'open_belt', 'open_item'].includes(nextAction.command)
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
            definition = {
                id: EXAMPLE_BELT_TEMPLATE_ID, name: EXAMPLE_BELT_NAME, type: EXAMPLE_BELT_TYPE,
                level: 182, statsTemplate: EXAMPLE_BELT_STATS_TEMPLATE,
                effectAliases: ITEM_EFFECT_FIELD_ALIASES[EXAMPLE_BELT_TEMPLATE_ID]
            };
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
        if (!SMITHMAGIC_ITEM_TYPES.has(itemType)) {
            return { result: invalid(operation, `Catalog item.type ${itemType} is not a supported smithmagic equipment type.`) };
        }
        if (operation === 'open_belt' && safeInteger(definition.type) !== EXAMPLE_BELT_TYPE) {
            return { result: invalid(operation, 'open_belt only accepts catalog item type 10 (belt).') };
        }
        const templateEffects = parseTemplate(definition.statsTemplate);
        if (!templateEffects.length) return { result: invalid(operation, 'The catalog statsTemplate did not contain parseable effect ranges.') };
        const effectPriorities = normalizeEffectPriorities(request.effectPriorities);
        if (effectPriorities === null) return { result: invalid(operation, 'effectPriorities must map effect IDs to positive finite numbers.') };
        const sameTarget = state.target.templateId === templateId;
        const weightOverrides = normalizeWeightOverrides(
            request.effectWeightOverrides ?? definition.effectWeightOverrides ?? (sameTarget ? state.target.effectWeightOverrides : undefined),
            request.runeWeightOverrides ?? definition.runeWeightOverrides ?? (sameTarget ? state.target.runeWeightOverrides : undefined)
        );
        if (weightOverrides === null) return { result: invalid(operation, 'Effect/rune weight overrides must map IDs to non-negative finite numbers.') };
        const targetPercentOfMax = safeInteger(request.targetPercentOfMax ?? state.target.targetPercentOfMax ?? DEFAULT_TARGET_PERCENT_OF_MAX);
        if (targetPercentOfMax === null || targetPercentOfMax < 90 || targetPercentOfMax > 100) {
            return { result: invalid(operation, 'targetPercentOfMax must be an integer from 90 through 100.') };
        }
        state.target = {
            templateId, name: definition.name, type: itemType, category: MAPPED_ITEMS_TYPES[itemType],
            level: safeInteger(definition.level), statsTemplate: definition.statsTemplate,
            effectAliases: definition.effectAliases && typeof definition.effectAliases === 'object'
                ? definition.effectAliases : (ITEM_EFFECT_FIELD_ALIASES[templateId] || {}),
            effectPriorities,
            effectWeightOverrides: weightOverrides.effects,
            runeWeightOverrides: weightOverrides.runes,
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

    function normalizeEffectPriorities(values) {
        if (values === undefined) return {};
        if (!values || typeof values !== 'object' || Array.isArray(values)) return null;
        const priorities = {};
        for (const [rawEffectId, rawPriority] of Object.entries(values)) {
            const effectId = normalizeEffectId(rawEffectId), priority = Number(rawPriority);
            if (effectId === null || !Number.isFinite(priority) || priority <= 0) return null;
            priorities[effectId] = priority;
        }
        return priorities;
    }

    function normalizeWeightOverrides(effectWeights, runeWeights) {
        const effects = {}, runes = {};
        if (effectWeights !== undefined) {
            if (!effectWeights || typeof effectWeights !== 'object' || Array.isArray(effectWeights)) return null;
            for (const [rawId, rawWeight] of Object.entries(effectWeights)) {
                const effectId = normalizeEffectId(rawId);
                const weight = typeof rawWeight === 'number' ? rawWeight :
                    typeof rawWeight === 'string' && rawWeight.trim() ? Number(rawWeight) : NaN;
                if (effectId === null || !Number.isFinite(weight) || weight < 0) return null;
                effects[effectId] = weight;
            }
        }
        if (runeWeights !== undefined) {
            if (!runeWeights || typeof runeWeights !== 'object' || Array.isArray(runeWeights)) return null;
            for (const [rawId, rawWeight] of Object.entries(runeWeights)) {
                const templateId = safeInteger(rawId);
                const weight = typeof rawWeight === 'number' ? rawWeight :
                    typeof rawWeight === 'string' && rawWeight.trim() ? Number(rawWeight) : NaN;
                if (templateId === null || templateId < 0 || !Number.isFinite(weight) || weight < 0) return null;
                runes[String(templateId)] = weight;
            }
        }
        return { effects, runes };
    }

    async function sendMapped(operation, request, expectedItemMovement = null, bankMovementContext = null) {
        let buyTier = null;
        if (operation === 'buy_rune') {
            const templateId = safeInteger(request.templateId), marketQuantity = safeInteger(request.quantity);
            const purchaseUnits = safeInteger(request.purchaseUnits) ?? (marketQuantity === 1 ? 1 : null);
            const totalPrice = safeInteger(request.price);
            const cap = safeInteger(request.maxUnitPrice ?? (MARKET_UNIT_PRICE_CAPS[templateId] ?? MAX_RUNE_UNIT_PRICE));
            if (!RUNE_CATALOG[templateId]) return invalid(operation, 'buy_rune requires a currently mapped rune template ID.');
            buyTier = MARKET_PURCHASE_TIERS.find(tier => tier.marketQuantity === marketQuantity && tier.units === purchaseUnits) || null;
            if (!buyTier) return invalid(operation, 'buy_rune requires a recorded market tier: EHB quantity 1, 2, or 3 for 1, 10, or 100 runes.');
            if (cap !== null && cap > MAX_RUNE_UNIT_PRICE) {
                return commandResult(operation, 'hard_price_cap_exceeded', { templateId, maxUnitPrice: cap, hardMaxUnitPrice: MAX_RUNE_UNIT_PRICE, reason: 'The hard per-unit rune cap cannot be raised.' });
            }
            if (cap === null || cap < 1) return commandResult(operation, 'needs_price_cap', { templateId, reason: 'A positive per-unit maxUnitPrice is required.' });
            const totalPriceCap = maxMarketTotalPrice(buyTier.units, cap);
            if (totalPrice === null || totalPrice < 1 || totalPriceCap === null || totalPrice > totalPriceCap) {
                return commandResult(operation, 'price_cap_exceeded', {
                    templateId, totalPrice, purchaseUnits: buyTier.units, maxUnitPrice: cap,
                    maxTotalPrice: totalPriceCap,
                    reason: 'The selected bundle exceeds the configured per-unit or bundle-total price cap; no buy packet was sent.'
                });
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
            const deadline = safeInteger(request.deadline);
            for (; ;) {
                const now = Date.now();
                const waitMs = Math.max(0, window.notBefore - now, RUNE_FUSE_DELAY_MIN_MS - (now - window.acknowledgedAt));
                if (waitMs === 0) break;
                if (deadline !== null && now + waitMs >= deadline) {
                    return commandResult(operation, 'total_timeout', { reason: 'The randomized rune-settle delay would exceed the persistent strategy deadline.' });
                }
                // Timers may wake fractionally before the requested millisecond;
                // re-check both the sampled deadline and minimum elapsed delay.
                await delay(waitMs + 1);
            }
            const elapsedMs = Date.now() - window.acknowledgedAt;
            if (deadline !== null && Date.now() >= deadline) {
                return commandResult(operation, 'total_timeout', { reason: 'The persistent strategy deadline expired while waiting for the rune-settle delay.' });
            }
            if (state.runeFuseWindow !== window || elapsedMs < RUNE_FUSE_DELAY_MIN_MS ||
                !state.exchangeOpen || state.exchangeItems[String(window.uid)]?.quantity !== 1) {
                return commandResult(operation, 'blocked', { reason: `Rune-to-fuse state or minimum sampled delay was not valid (${elapsedMs} ms); re-place one rune before fusion.` });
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
        } else if (operation === 'open_item' || operation === 'open_zaapi') {
            Object.assign(fields, authorization.sendSpec.fixedFields || {});
            for (const [requestField, messageField] of Object.entries(mappedFields)) {
                const value = safeInteger(request[requestField]);
                if (value === null || value < 0) {
                    return commandResult(operation, 'invalid_command', { blocker: { reason: `${requestField} must be a confirmed non-negative tool-action value.` } });
                }
                fields[messageField] = value;
            }
        } else if (['use_subway', 'open_bank_dialog', 'reply_bank_dialog'].includes(operation)) {
            Object.assign(fields, authorization.sendSpec.fixedFields || {});
            for (const [requestField, messageField] of Object.entries(mappedFields)) {
                const value = safeInteger(request[requestField]);
                const allowObservedBankDialogId = operation === 'open_bank_dialog' && requestField === 'dialogId' && value === BANK_WITHDRAWAL_DIALOG_ID;
                if (value === null || (value < 0 && !allowObservedBankDialogId)) {
                    return commandResult(operation, 'invalid_command', { blocker: { reason: `${requestField} must be a valid value from the live map or bank dialog.` } });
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
                ['open_belt', 'open_item', 'open_market'].includes(operation) ? ROUTES.openAck :
                    operation === 'open_zaapi' ? ROUTES.subwayList :
                        operation === 'open_bank_dialog' ? ROUTES.dialogOpenAck :
                            operation === 'reply_bank_dialog' ? ROUTES.openAck :
                                ['deposit_bank', 'withdraw_bank'].includes(operation) ? ROUTES.storageMovement :
                                    operation === 'use_subway' ? null :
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
            } : ['deposit_bank', 'withdraw_bank'].includes(operation) ? {
                inventoryRevision: state.inventory.revision,
                quantity: itemsForTemplate(safeInteger(expectedItemMovement?.templateId)).reduce((sum, item) => sum + item.quantity, 0)
            } : null;
        const pending = {
            operation, route: authorization.route, message: authorization.message, ackRoute, before, expectedItemMovement,
            expectedBankMovement: ['deposit_bank', 'withdraw_bank'].includes(operation) ? {
                templateId: expectedItemMovement?.templateId,
                uid: safeInteger(bankMovementContext?.storageUid ?? expectedItemMovement?.uid),
                inventoryUid: expectedItemMovement?.uid,
                quantity: expectedItemMovement?.quantity, sign: expectedItemMovement?.sign,
                storageQuantityBefore: bankMovementContext?.storageQuantityBefore,
                inventoryRevision: state.inventory.revision,
                inventoryQuantityBefore: bankMovementContext?.inventoryQuantityBefore ?? itemsForTemplate(safeInteger(expectedItemMovement?.templateId))
                    .reduce((sum, item) => sum + Math.max(0, safeInteger(item.quantity) ?? 0), 0)
            } : null,
            expectedPurchase: operation === 'buy_rune' ? {
                templateId: safeInteger(request.templateId), listingUid: safeInteger(request.listingUid),
                quantity: buyTier.units, marketQuantity: buyTier.marketQuantity,
                price: safeInteger(request.price) / buyTier.units, totalPrice: safeInteger(request.price)
            } : null,
            marketMapId: operation === 'open_market' ? safeInteger(request.marketMapId) : null,
            expectedToolSkillId: operation === 'open_item' ? safeInteger(request.skillId) : null,
            targetMapId: operation === 'use_subway' ? safeInteger(request.mapId) : null,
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

    async function openItemStep(request = {}, targetItem = selectedTargetItemLocal(), resultOperation = 'open_item') {
        if (state.exchangeOpen) return commandResult(resultOperation, 'already_open', { acknowledgementObserved: true });
        if (state.marketOpen) return commandResult(resultOperation, 'blocked', { reason: 'Close the rune market exchange before opening smithmagic.' });
        if (state.bankOpen) return commandResult(resultOperation, 'blocked', { reason: 'Close the bank exchange before opening smithmagic.' });
        const itemType = safeInteger(targetItem?.type ?? state.target.type);
        const skillId = SMITHMAGIC_TOOL_SKILL_BY_ITEM_TYPE[itemType];
        if (skillId === undefined) {
            return commandResult(resultOperation, 'tool_action_unmapped', {
                itemType, reason: 'No recorded smithmagic tool skillId is registered for this item type; open the tool manually or map the action from live evidence.'
            });
        }
        if (request.skillId !== undefined && safeInteger(request.skillId) !== skillId) {
            return commandResult(resultOperation, 'tool_action_mismatch', { itemType, requestedSkillId: request.skillId, mappedSkillId: skillId });
        }
        const authorization = routeStatus('open_item');
        if (!authorization.allowed) return commandResult(resultOperation, 'blocked', { blocker: authorization });

        const observedTool = state.lastSmithmagicTool && safeInteger(state.lastSmithmagicTool.itemType) === itemType
            ? state.lastSmithmagicTool : null;
        const interactiveElementId = safeInteger(request.interactiveElementId ?? observedTool?.interactiveElementId);
        let interactiveCellId = safeInteger(request.interactiveCellId ?? observedTool?.interactiveCellId);
        if (interactiveElementId === null || interactiveElementId < 0) {
            return commandResult(resultOperation, 'needs_interactive_element', {
                targetItem: targetItem ? { uid: targetItem.uid, templateId: targetItem.templateId, type: itemType } : null,
                itemType, skillId,
                blocker: 'Supply the current map interactiveElementId observed for this item-type smithmagic tool.'
            });
        }
        const ackTimeoutMs = safeInteger(request.ackTimeoutMs ?? 8000);
        const totalTimeoutMs = safeInteger(request.totalTimeoutMs ?? 30000);
        const mapTimeoutMs = safeInteger(request.mapTimeoutMs ?? 20000);
        const settleDelayMs = safeInteger(request.settleDelayMs ?? 250);
        if (ackTimeoutMs === null || ackTimeoutMs < 1000 || ackTimeoutMs > 20000 ||
            totalTimeoutMs === null || totalTimeoutMs < 1000 || totalTimeoutMs > 55000 ||
            mapTimeoutMs === null || mapTimeoutMs < 1000 || mapTimeoutMs > 30000 ||
            settleDelayMs === null || settleDelayMs < 0 || settleDelayMs > 2000) {
            return invalid(resultOperation, 'Use ackTimeoutMs 1000–20000, totalTimeoutMs 1000–55000, mapTimeoutMs 1000–30000 and settleDelayMs 0–2000.');
        }
        const deadline = Date.now() + totalTimeoutMs;
        const remainingMs = () => Math.max(1, deadline - Date.now());
        let mapStatus;
        try { mapStatus = await Map.status(); }
        catch (error) { return commandResult(resultOperation, 'blocked', { reason: `Could not read current map status: ${String(error?.message || error)}` }); }

        const world = mapStatus?.worldState;
        const mapId = safeInteger(world?.currentMapId);
        let position = world?.connectionPosition;
        if (mapId === null || !position || position.stale === true || safeInteger(position.mapId) !== mapId ||
            safeInteger(position.cellId) === null) {
            return commandResult(resultOperation, 'needs_position', {
                targetItem: targetItem ? { uid: targetItem.uid, templateId: targetItem.templateId, type: itemType } : null,
                reason: 'A fresh client-correlated position is required before approaching the smithmagic interactive.'
            });
        }
        const characterId = safeInteger(cachedWorldState()?.character?.identity?.id);
        const actorId = safeInteger(position.actorId ?? world?.connectionActorId);
        if (characterId !== null && actorId !== null && actorId !== characterId) {
            return commandResult(resultOperation, 'needs_self_position', {
                mapId, cellId: safeInteger(position.cellId), actorId, characterId,
                reason: 'The current map position is not correlated to confirmed Self.'
            });
        }

        const mapLoadedAt = safeInteger(world?.mapLoadedAt);
        const renderWaitMs = mapLoadedAt === null ? 0 : Math.max(0, MARKET_MAP_RENDER_SETTLE_MS - (Date.now() - mapLoadedAt));
        if (Date.now() + renderWaitMs >= deadline) {
            return commandResult(resultOperation, 'total_timeout', { mapId, reason: 'The current map render wait would exceed the bounded FM-open runtime.' });
        }
        if (renderWaitMs > 0) await delay(renderWaitMs);
        mapStatus = await Map.status();
        const loadedWorld = mapStatus?.worldState;
        position = loadedWorld?.connectionPosition;
        if (safeInteger(loadedWorld?.currentMapId) !== mapId || !position || position.stale === true ||
            safeInteger(position.mapId) !== mapId || safeInteger(position.cellId) === null) {
            return commandResult(resultOperation, 'map_or_position_changed', {
                mapId, currentMapId: safeInteger(loadedWorld?.currentMapId),
                reason: 'The map or client-correlated position changed during the render wait.'
            });
        }

        const startCell = safeInteger(position.cellId);
        let approach;
        try {
            approach = await GetTargetWorkCellWithRetries(itemType, {
                mapId, startCell, interactiveElementId, interactiveCellId
            });
        }
        catch (error) { return commandResult(resultOperation, 'approach_unavailable', { mapId, startCell, reason: String(error?.message || error) }); }
        if (approach.status !== 'work_cell_selected') return commandResult(resultOperation, 'approach_unavailable', {
            mapId, startCell, interactiveElementId, reason: approach.reason || approach.status, workCell: approach
        });
        interactiveCellId = safeInteger(approach.interactiveCellId);
        let approachCell = safeInteger(approach.cellId);
        if (approachCell === null) return commandResult(resultOperation, 'approach_unavailable', { mapId, startCell, interactiveElementId, reason: 'GetTargetWorkCell did not return a cell ID.' });
        let movement = null;
        if (approachCell !== startCell) {
            const candidateCells = [approachCell, ...(approach.candidates || []).map(candidate => safeInteger(candidate.cellId))]
                .filter(Number.isSafeInteger);
            const moved = await moveToFirstReachableCell(mapId, candidateCells, {
                timeoutMs: mapTimeoutMs, deadline: Date.now() + remainingMs()
            });
            if (moved.error) {
                return commandResult(resultOperation, 'approach_failed', {
                    mapId, startCell, approachCell, reason: moved.error, movementAttempts: moved.failures || []
                });
            }
            movement = moved.movement;
            approachCell = moved.target;
            mapStatus = await Map.status();
            const arrivedWorld = mapStatus?.worldState;
            position = arrivedWorld?.connectionPosition;
            if (safeInteger(arrivedWorld?.currentMapId) !== mapId || !position || position.stale === true ||
                safeInteger(position.mapId) !== mapId || safeInteger(position.cellId) !== approachCell) {
                return commandResult(resultOperation, 'approach_unconfirmed', {
                    mapId, approachCell, currentMapId: safeInteger(arrivedWorld?.currentMapId),
                    position: position || null,
                    reason: 'The confirmed Self position did not reach the selected free approach cell.'
                });
            }
            if (Date.now() + SMITHMAGIC_POST_ARRIVAL_SETTLE_MS >= deadline) {
                return commandResult(resultOperation, 'total_timeout', {
                    mapId, startCell, approachCell, movement,
                    reason: 'The 3-second post-arrival settle would exceed the bounded FM-open runtime; the tool action was not sent.'
                });
            }
            pushHistory({ event: 'smithmagic_post_arrival_settle_wait', mapId, cellId: approachCell,
                waitMs: SMITHMAGIC_POST_ARRIVAL_SETTLE_MS });
            await delay(SMITHMAGIC_POST_ARRIVAL_SETTLE_MS);
            mapStatus = await Map.status();
            const settledWorld = mapStatus?.worldState;
            position = settledWorld?.connectionPosition;
            if (safeInteger(settledWorld?.currentMapId) !== mapId || !position || position.stale === true ||
                safeInteger(position.mapId) !== mapId || safeInteger(position.cellId) !== approachCell) {
                return commandResult(resultOperation, 'approach_unconfirmed', {
                    mapId, startCell, approachCell, movement,
                    position: position || null,
                    reason: 'The confirmed Self position changed during the 3-second post-arrival settle; the tool action was not sent.'
                });
            }
        }

        const sent = await sendMapped('open_item', { ...request, interactiveElementId, skillId });
        if (sent.status !== 'awaiting_server_ack') return { ...sent, mapId, startCell, approachCell, movement };
        const pendingSentAt = state.pending?.sentAt ?? Date.now();
        const ack = await waitForPendingAckWithLateRetries('open_item', pendingSentAt, ackTimeoutMs, deadline);
        if (ack.result === 'ack_timeout') {
            return commandResult(resultOperation, 'ack_timeout', {
                targetItem: targetItem ? { uid: targetItem.uid, templateId: targetItem.templateId, type: itemType } : null,
                itemType, skillId, mapId, approachCell, movement, ack,
                reason: 'The GA500 open-tool request was sent but the matching ECK3 skill acknowledgement was not observed; inspect FM.status before retrying.'
            });
        }
        if (ack.result === 'server_rejected') return commandResult(resultOperation, 'server_rejected', { itemType, skillId, mapId, approachCell, movement, ack });
        if (!state.exchangeOpen) return commandResult(resultOperation, 'ack_state_mismatch', { itemType, skillId, mapId, approachCell, movement, ack });
        if (settleDelayMs) await delay(settleDelayMs);
        refreshInventory(); refreshKamas();
        state.smithMagicMapId = mapId;
        state.lastSmithmagicTool = {
            interactiveElementId, interactiveCellId,
            skillId, itemType, mapId, cellId: approachCell, workCellId: approachCell,
            footprintCellIds: Array.isArray(approach.footprintCellIds) ? approach.footprintCellIds.slice() : null,
            observedAt: Date.now()
        };
        return commandResult(resultOperation, 'open_confirmed', {
            targetItem: targetItem ? { uid: targetItem.uid, templateId: targetItem.templateId, name: targetItem.name, type: itemType } : null,
            itemType, skillId, interactiveElementId, interactiveCellId: approach.interactiveCellId,
            mapId, startCell, approachCell, moved: approachCell !== startCell, movement, ack
        });
    }

    async function openBeltStep(request = {}, targetItem = selectedTargetItemLocal()) {
        if (safeInteger(targetItem?.type ?? state.target.type) !== EXAMPLE_BELT_TYPE) {
            return commandResult('open_belt', 'invalid_item_type', { reason: 'openBelt is a compatibility alias for belt item.type 10; use openItem for another supported type.' });
        }
        return openItemStep(request, targetItem, 'open_belt');
    }

    async function openMarketStep(request = {}) {
        if (state.marketOpen) return commandResult('open_market', 'already_open', { marketMapId: state.marketMapId ?? currentMapIdFromCache() });
        if (state.bankOpen) return commandResult('open_market', 'blocked', { reason: 'Close the bank exchange before opening the rune market.' });
        if (state.pending && state.pending.operation !== 'open_market') {
            return commandResult('open_market', 'blocked', { reason: `A ${state.pending.operation} operation is awaiting server confirmation.` });
        }
        const ackTimeoutMs = safeInteger(request.ackTimeoutMs ?? 8000);
        const totalTimeoutMs = safeInteger(request.totalTimeoutMs ?? 30000);
        const settleDelayMs = safeInteger(request.settleDelayMs ?? 250);
        if (ackTimeoutMs === null || ackTimeoutMs < 1000 || ackTimeoutMs > 20000 ||
            totalTimeoutMs === null || totalTimeoutMs < 1000 || totalTimeoutMs > 55000 ||
            settleDelayMs === null || settleDelayMs < 0 || settleDelayMs > 2000) {
            return invalid('open_market', 'Use ackTimeoutMs 1000–20000, totalTimeoutMs 1000–55000 and settleDelayMs 0–2000.');
        }
        const targetId = safeInteger(request.targetId ?? -1);
        if (targetId === null || targetId < -1) return invalid('open_market', 'targetId must be -1 for the current remote NPC request or a non-negative ID.');
        const mapStatus = await Map.status();
        const marketMapId = safeInteger(request.marketMapId ?? mapStatus?.worldState?.currentMapId);
        if (marketMapId === null) return commandResult('open_market', 'blocked', { reason: 'A fresh current market map ID is required.' });
        const deadline = Date.now() + totalTimeoutMs;
        const ready = await waitForMarketMapReady(marketMapId, deadline);
        if (ready.error) return commandResult('open_market', ready.error, { reason: ready.reason, marketMapId });

        function confirmed(ack, attempts) {
            if (settleDelayMs) return delay(settleDelayMs).then(() => {
                refreshInventory(); refreshKamas();
                return commandResult('open_market', 'market_open_confirmed', { ack, attempts, marketMapId, marketMapSettleWaitMs: ready.waitMs });
            });
            refreshInventory(); refreshKamas();
            return Promise.resolve(commandResult('open_market', 'market_open_confirmed', { ack, attempts, marketMapId, marketMapSettleWaitMs: ready.waitMs }));
        }

        for (let attempt = 1; attempt <= OPEN_MARKET_MAX_ATTEMPTS; attempt += 1) {
            if (state.marketOpen) return commandResult('open_market', 'already_open', { marketMapId, attempts: attempt - 1 });
            if (state.pending) {
                if (state.pending.operation !== 'open_market') {
                    return commandResult('open_market', 'blocked', { reason: `A ${state.pending.operation} operation is awaiting server confirmation.` });
                }
                const previousSentAt = state.pending.sentAt;
                const lateAck = await waitForPendingAck('open_market', previousSentAt,
                    Math.min(OPEN_MARKET_LATE_ACK_GRACE_MS, Math.max(1, deadline - Date.now())));
                if (state.marketOpen || lateAck.result === 'market_open_confirmed') return confirmed(lateAck, attempt - 1);
                if (lateAck.result === 'server_rejected') return commandResult('open_market', 'server_rejected', { ack: lateAck, attempts: attempt - 1 });
                if (state.pending?.operation === 'open_market' && state.pending.sentAt === previousSentAt && attempt === 1) {
                    state.pending = null;
                    pushHistory({ event: 'open_market_timeout_cleared_for_retry', sentAt: previousSentAt });
                } else if (state.pending) {
                    return commandResult('open_market', 'ack_timeout', { reason: 'The previous open-market request is still ambiguous; inspect FM.status before retrying.', attempts: attempt - 1 });
                }
            }
            if (Date.now() >= deadline) return commandResult('open_market', 'total_timeout', { attempts: attempt - 1 });
            const sentAt = Date.now();
            const sent = await sendMapped('open_market', { requestType: 1, targetId, marketMapId });
            if (sent.status !== 'awaiting_server_ack') {
                if (sent.status === 'send_rejected' && attempt < OPEN_MARKET_MAX_ATTEMPTS) {
                    await delay(Math.min(OPEN_MARKET_RETRY_DELAY_MS, Math.max(1, deadline - Date.now())));
                    continue;
                }
                return { ...sent, attempts: attempt };
            }
            const pendingSentAt = state.pending?.sentAt ?? sentAt;
            const ack = await waitForPendingAck('open_market', pendingSentAt,
                Math.min(ackTimeoutMs, Math.max(1, deadline - Date.now())));
            if (state.marketOpen || ack.result === 'market_open_confirmed') return confirmed(ack, attempt);
            if (ack.result === 'server_rejected') return commandResult('open_market', 'server_rejected', { ack, attempts: attempt });
            if (ack.result !== 'ack_timeout') return commandResult('open_market', ack.result || 'blocked', { ack, attempts: attempt });
            if (attempt === OPEN_MARKET_MAX_ATTEMPTS) {
                return commandResult('open_market', 'ack_timeout', {
                    ack, attempts: attempt,
                    reason: 'The remote Big Store did not acknowledge after a bounded retry; inspect FM.status before another attempt.'
                });
            }
            const lateAck = await waitForPendingAck('open_market', pendingSentAt,
                Math.min(OPEN_MARKET_LATE_ACK_GRACE_MS, Math.max(1, deadline - Date.now())));
            if (state.marketOpen || lateAck.result === 'market_open_confirmed') return confirmed(lateAck, attempt);
            if (lateAck.result === 'server_rejected') return commandResult('open_market', 'server_rejected', { ack: lateAck, attempts: attempt });
            if (state.pending?.operation === 'open_market' && state.pending.sentAt === pendingSentAt) {
                state.pending = null;
                pushHistory({ event: 'open_market_retry_armed', attempt, sentAt: pendingSentAt });
            }
            await delay(Math.min(OPEN_MARKET_RETRY_DELAY_MS, Math.max(1, deadline - Date.now())));
        }
        return commandResult('open_market', 'ack_timeout', { attempts: OPEN_MARKET_MAX_ATTEMPTS });
    }

    async function sendMarketStep(operation, request = {}) {
        if (!state.marketOpen) return commandResult(operation, 'blocked', { reason: 'The Big Store exchange is not confirmed open.' });
        if (state.pending) return commandResult(operation, 'blocked', { reason: `A ${state.pending.operation} operation is awaiting server confirmation.` });
        const ackTimeoutMs = safeInteger(request.ackTimeoutMs ?? 8000);
        const settleDelayMs = safeInteger(request.settleDelayMs ?? 250);
        if (ackTimeoutMs === null || ackTimeoutMs < 1000 || ackTimeoutMs > 20000 ||
            settleDelayMs === null || settleDelayMs < 0 || settleDelayMs > 2000) {
            return invalid(operation, 'Use ackTimeoutMs 1000–20000 and settleDelayMs 0–2000.');
        }
        if (operation === 'buy_rune') {
            refreshInventory(); refreshKamas();
            if (state.inventory.stale || state.kamas === null) return commandResult(operation, 'blocked', { reason: 'Fresh inventory and Account.onStats kamas are required before buying.' });
            const templateId = safeInteger(request.templateId), listingUid = safeInteger(request.listingUid);
            const marketQuantity = safeInteger(request.marketQuantity ?? request.quantity);
            const purchaseUnits = safeInteger(request.purchaseUnits);
            const tier = MARKET_PURCHASE_TIERS.find(item => item.marketQuantity === marketQuantity && item.units === purchaseUnits);
            const totalPrice = safeInteger(request.price);
            if (templateId === null || listingUid === null || !tier || totalPrice === null) return invalid(operation, 'buyRune requires templateId, listingUid, an observed marketQuantity tier, purchaseUnits, and total price.');
            const listing = state.marketListings;
            if (!listing || listing.templateId !== templateId || Date.now() - listing.observedAt > 5000) {
                return commandResult(operation, 'blocked', { reason: 'A fresh market listing for this rune template is required before buying.' });
            }
            const offer = (listing.offers || []).find(item => item.listingUid === listingUid && item.templateId === templateId);
            const observedTotalPrice = safeInteger(offer?.priceTiers?.[tier.marketQuantity - 1]?.price);
            if (observedTotalPrice === null || observedTotalPrice !== totalPrice) {
                return commandResult(operation, 'blocked', { reason: 'The selected listing/tier total does not match the fresh server offer.' });
            }
            const cap = safeInteger(request.maxUnitPrice ?? (MARKET_UNIT_PRICE_CAPS[templateId] ?? MAX_RUNE_UNIT_PRICE));
            if (cap === null || cap < 1 || cap > MAX_RUNE_UNIT_PRICE) return commandResult(operation, 'hard_price_cap_exceeded', { templateId, maxUnitPrice: cap, hardMaxRuneUnitPrice: MAX_RUNE_UNIT_PRICE });
            const totalPriceCap = maxMarketTotalPrice(tier.units, cap);
            if (totalPriceCap === null || totalPrice > totalPriceCap) return commandResult(operation, 'price_cap_exceeded', {
                templateId, listingUid, purchaseUnits: tier.units, totalPrice, maxUnitPrice: cap, maxTotalPrice: totalPriceCap
            });
            const available = sessionBudgetRemaining();
            if (available === null || totalPrice > available) return commandResult(operation, 'budget_exhausted', { templateId, listingUid, purchaseUnits: tier.units, totalPrice, cashAvailable: available ?? 0 });
            request = { ...request, quantity: tier.marketQuantity, purchaseUnits: tier.units, maxUnitPrice: cap };
        }
        const sentAt = Date.now();
        const sent = await sendMapped(operation, request);
        if (sent.status !== 'awaiting_server_ack') return sent;
        const pendingSentAt = state.pending?.sentAt ?? sentAt;
        const ack = await waitForPendingAckWithLateRetries(operation, pendingSentAt, ackTimeoutMs,
            Date.now() + Math.max(ackTimeoutMs * 4, ackTimeoutMs));
        if (ack.result === 'ack_timeout') return commandResult(operation, 'ack_timeout', { ack, reason: `${operation} was sent but not confirmed; inspect FM.status before retrying.` });
        if (ack.result === 'server_rejected') return commandResult(operation, 'server_rejected', { ack });
        if (settleDelayMs) await delay(settleDelayMs);
        refreshInventory(); refreshKamas();
        return commandResult(operation, ack.result || 'complete', { ack });
    }

    async function handleInternalRequest(request) {
        const operation = request?.operation;
        const allowed = ['status', 'query_items', 'open_market', 'market_type_list', 'market_items_list', 'market_average_price', 'buy_rune', 'open_belt', 'open_item', 'set_target', 'get_target_work_cell', 'put_item', 'put_rune', 'remove_item', 'fuse_once', 'close', 'plan', 'optimize_to_90', 'optimize_to_max', 'start_strategy', 'strategy_result', 'buy_runes', 'buy_runes_batch', 'withdraw_runes_from_bank', 'rune_stock_for', 'begin_session_budget', 'end_session_budget'];
        if (!allowed.includes(operation)) return invalid(operation || null, `Supported operations: ${allowed.join(', ')}`);
        refreshInventory();

        if (operation === 'status') return getStatus();
        if (operation === 'query_items') return queryInventory(request);
        if (operation === 'plan') return commandResult(operation, 'complete', {
            plan: planResult({ patternScope: request.patternScope ?? state.target.patternScope ?? 'profession' })
        });
        if (operation === 'get_target_work_cell') return GetTargetWorkCellWithRetries(request.type ?? 'belt', request);
        if (operation === 'start_strategy') return startStrategy(request);
        if (operation === 'strategy_result') return strategyResult();
        if (operation === 'optimize_to_90') return optimizeTo90(request);
        if (operation === 'optimize_to_max') return optimizeToMax(request);
        if (operation === 'buy_runes') return BuyRunes(request.type, request.quantity ?? request.qty, request);
        if (operation === 'buy_runes_batch') return BuyRunesBatch(request.requests, request);
        if (operation === 'withdraw_runes_from_bank') return WithdrawRunesFromBank(request.requests, request);
        if (operation === 'rune_stock_for') return runRuneStockFor(request);
        if (operation === 'begin_session_budget') return beginSessionBudget(request);
        if (operation === 'end_session_budget') return endSessionBudget();
        if (optimizationRunning || buyRunesRunning) return commandResult(operation, 'blocked', { reason: 'An FM optimizer or rune-buy operation is active; wait for its confirmed result before issuing another write.' });
        if (state.pending && !(operation === 'open_market' && state.pending.operation === 'open_market')) {
            return commandResult(operation, 'blocked', { reason: `A ${state.pending.operation} operation is awaiting server confirmation.` });
        }
        if (operation === 'open_market') return openMarketStep(request);
        if (['market_type_list', 'market_items_list', 'market_average_price', 'buy_rune'].includes(operation)) {
            return sendMarketStep(operation, request);
        }

        if (operation === 'set_target') {
            const picked = chooseTargetItem(request, operation);
            if (picked.result) return picked.result;
            const effects = normalizeRequestedEffects(request.effectIds);
            if (effects.error) return invalid(operation, effects.error);
            state.target.effectIds = effects.effectIds;
            if (request.effectPriorities !== undefined) {
                const priorities = normalizeEffectPriorities(request.effectPriorities);
                if (priorities === null) return invalid(operation, 'effectPriorities must map effect IDs to positive finite numbers.');
                state.target.effectPriorities = priorities;
            }
            const effectPlan = effectPlans(picked.targetItem);
            return commandResult(operation, 'target_set', {
                targetItem: { templateId: picked.targetItem.templateId, uid: picked.targetItem.uid, name: state.target.name, type: state.target.type, instanceIndex: state.target.instanceIndex },
                targetPercentOfMax: state.target.targetPercentOfMax,
                effects: effectPlan.plans,
                itemWeight: effectPlan.weightModel,
                weightBlockers: effectPlan.plans.filter(effect => effect.status === 'weight_unresolved').map(effect => effect.effectId)
            });
        }

        if (operation === 'open_belt' || operation === 'open_item') {
            const existingEffectIds = state.target.templateId === safeInteger(request.templateId) &&
                Array.isArray(state.target.effectIds) && state.target.effectIds.length
                ? state.target.effectIds.slice() : null;
            const existingEffectPriorities = state.target.templateId === safeInteger(request.templateId)
                ? { ...(state.target.effectPriorities || {}) } : null;
            const picked = chooseTargetItem(request, operation);
            if (picked.result) return picked.result;
            if (request.effectIds !== undefined) {
                const requestedEffects = normalizeRequestedEffects(request.effectIds);
                if (requestedEffects.error) return invalid(operation, requestedEffects.error);
                state.target.effectIds = requestedEffects.effectIds;
            } else if (existingEffectIds) {
                state.target.effectIds = existingEffectIds;
            }
            if (request.effectPriorities !== undefined) {
                const priorities = normalizeEffectPriorities(request.effectPriorities);
                if (priorities === null) return invalid(operation, 'effectPriorities must map effect IDs to positive finite numbers.');
                state.target.effectPriorities = priorities;
            } else if (existingEffectPriorities) {
                state.target.effectPriorities = existingEffectPriorities;
            }
            const targetItem = { templateId: picked.targetItem.templateId, uid: picked.targetItem.uid, name: state.target.name, type: state.target.type, instanceIndex: state.target.instanceIndex };
            if (state.marketOpen) return commandResult(operation, 'blocked', { targetItem, reason: 'Close the rune market exchange before opening smithmagic.' });
            if (state.exchangeOpen) return commandResult(operation, 'already_open', { targetItem, acknowledgementObserved: true });
            const result = operation === 'open_belt'
                ? await openBeltStep(request, picked.targetItem)
                : await openItemStep(request, picked.targetItem, operation);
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
            if (!state.exchangeOpen && !state.marketOpen && !state.bankOpen) return commandResult(operation, 'already_closed', { exchangeOpen: false, marketOpen: false, bankOpen: false });
            return sendMapped(operation, request);
        }

        // Retain the generic mapped sender as a final guarded path for future
        // versioned mappings, but no command reaches it without authorization.
        return sendMapped(operation, request);
    }

    async function runPrepForItem(request = {}) {
        if (trainingBatchRunning || prepRunning || buyRunesRunning || optimizationRunning || state.pending) return commandResult('run_prep_for_item', 'blocked', {
            reason: 'Wait for the current FM operation to finish before starting a new item-prep run.'
        });
        refreshInventory();
        refreshKamas();
        if (state.inventory.stale || state.kamas === null) return commandResult('run_prep_for_item', 'blocked', {
            reason: 'Fresh authoritative inventory and Account stats are required before rune preparation.'
        });
        const templateId = safeInteger(request.templateId ?? request.itemDefinition?.id ??
            (String(request.itemName || '').toLowerCase().includes('rasbou') ? EXAMPLE_BELT_TEMPLATE_ID : null));
        const itemCount = safeInteger(request.itemCount ?? request.count ?? 10);
        const targetPercentOfMax = safeInteger(request.targetPercentOfMax ?? DEFAULT_TARGET_PERCENT_OF_MAX);
        if (targetPercentOfMax === null || targetPercentOfMax < MIN_STRATEGY_TARGET_PERCENT_OF_MAX || targetPercentOfMax > 100) {
            return invalid('run_prep_for_item', `targetPercentOfMax must be an integer from ${MIN_STRATEGY_TARGET_PERCENT_OF_MAX} through 100.`);
        }
        if (itemCount === null || itemCount < 1 || itemCount > 20) {
            return invalid('run_prep_for_item', 'itemCount must be between 1 and 20.');
        }
        const itemUpBudgetLimit = resolveItemUpBudgetLimit(templateId, request.maxItemUpBudgetKamas);
        if (itemUpBudgetLimit.error) return invalid('run_prep_for_item', itemUpBudgetLimit.error);
        const prepRequest = { ...request, templateId, itemCount, targetPercentOfMax };
        const plan = await runRuneStockFor({ ...prepRequest, dryRun: true });
        if (plan.status !== 'planned') return commandResult('run_prep_for_item', plan.status, { plan, reason: plan.reason });
        if (request.dryRun === true) return plan;

        const sessionBudgetLimit = resolveSessionBudgetKamas(request,
            itemUpBudgetLimit.maxItemUpBudgetKamas * itemCount);
        if (sessionBudgetLimit.error) return invalid('run_prep_for_item', sessionBudgetLimit.error);
        const budget = beginSessionBudget({
            budgetKamas: sessionBudgetLimit.budgetKamas, replace: true,
            sessionBudgetSource: sessionBudgetLimit.source,
            itemUpBudgetKamas: itemUpBudgetLimit.maxItemUpBudgetKamas, itemCount
        });
        if (budget.status !== 'budget_started') return commandResult('run_prep_for_item', budget.status, {
            budget, reason: budget.reason || 'Could not start a fresh session cash cap for this preparation run.'
        });

        const startedAt = Date.now();
        prepRunning = true;
        state.preparation = {
            status: 'running', startedAt, finishedAt: null, request: prepRequest,
            budget: clone(budget.sessionBudget), plan: clone(plan), result: null, error: null
        };
        Promise.resolve()
            .then(() => runRuneStockFor({ ...prepRequest, dryRun: false }))
            .then(result => {
                state.preparation.status = result.status;
                state.preparation.result = clone(result);
                state.preparation.finishedAt = Date.now();
            })
            .catch(error => {
                state.preparation.status = 'error';
                state.preparation.error = String(error?.message || error);
                state.preparation.finishedAt = Date.now();
            })
            .finally(() => { prepRunning = false; });
        return commandResult('run_prep_for_item', 'prep_started', {
            startedAt, templateId, itemCount, targetPercentOfMax,
            targetRuneTemplateCount: plan.targets.length,
            sessionBudgetKamas: sessionBudgetLimit.budgetKamas, budget
        });
    }

    async function runStrategyForItem(request = {}, fromTrainingBatch = false) {
        if ((trainingBatchRunning && !fromTrainingBatch) || prepRunning || buyRunesRunning || optimizationRunning || state.pending) return commandResult('run_strategy_for_item', 'blocked', {
            reason: 'Wait for the current FM operation to finish before starting an item strategy.'
        });
        refreshInventory();
        refreshKamas();
        if (state.inventory.stale || state.kamas === null) return commandResult('run_strategy_for_item', 'blocked', {
            reason: 'Fresh authoritative inventory and Account stats are required before starting a strategy.'
        });
        const training = trainingSessionId(request.trainingSessionId);
        if (training.error) return invalid('run_strategy_for_item', training.error);
        if (request.patternScope !== undefined && !['profession', 'item'].includes(request.patternScope)) {
            return invalid('run_strategy_for_item', 'patternScope must be profession or item.');
        }
        const templateId = safeInteger(request.templateId ?? request.itemDefinition?.id ?? state.target.templateId);
        if (templateId === null) return invalid('run_strategy_for_item', 'templateId or itemDefinition.id is required.');
        const candidates = itemsForTemplate(templateId);
        if (!candidates.length) return commandResult('run_strategy_for_item', 'needs_item', { templateId, reason: 'No current item instance matches the requested template.' });
        let instanceIndex = safeInteger(request.instanceIndex ?? state.target.instanceIndex ?? (candidates.length === 1 ? 0 : null));
        if (typeof request.itemBudgetId === 'string' && request.itemBudgetId.trim()) {
            const existingBudget = itemUpBudgetLedgerForId(templateId, request.itemBudgetId.trim());
            if (existingBudget) {
                const identity = resolveItemUpBudgetTarget(templateId, request.itemBudgetId.trim(), candidates);
                if (identity.status !== 'matched') return commandResult('run_strategy_for_item',
                    identity.status === 'ambiguous' ? 'item_identity_ambiguous' : 'item_identity_unresolved', {
                        templateId, itemBudgetId: request.itemBudgetId.trim(),
                        candidateUids: identity.candidateUids || candidates.map(item => item.uid),
                        reason: identity.reason || 'The item budget cannot be safely matched to a current item UID.'
                    });
                instanceIndex = candidates.findIndex(item => item.uid === identity.item.uid);
            }
        }
        if (instanceIndex === null || instanceIndex < 0 || instanceIndex >= candidates.length) return commandResult('run_strategy_for_item', 'needs_item_selection', {
            templateId, candidateCount: candidates.length, reason: 'Supply an instanceIndex when multiple matching items are carried.'
        });
        const targetPercentOfMax = safeInteger(request.targetPercentOfMax ?? DEFAULT_TARGET_PERCENT_OF_MAX);
        if (targetPercentOfMax === null || targetPercentOfMax < MIN_STRATEGY_TARGET_PERCENT_OF_MAX || targetPercentOfMax > 100) {
            return invalid('run_strategy_for_item', `targetPercentOfMax must be an integer from ${MIN_STRATEGY_TARGET_PERCENT_OF_MAX} through 100.`);
        }
        const itemUpBudgetLimit = resolveItemUpBudgetLimit(templateId, request.maxItemUpBudgetKamas);
        if (itemUpBudgetLimit.error) return invalid('run_strategy_for_item', itemUpBudgetLimit.error);
        const hasExplicitSessionBudget = request.sessionBudgetKamas !== undefined || request.budgetKamas !== undefined;
        const sessionBudgetLimit = resolveSessionBudgetKamas(request, itemUpBudgetLimit.maxItemUpBudgetKamas);
        if (sessionBudgetLimit.error) return invalid('run_strategy_for_item', sessionBudgetLimit.error);
        if (state.sessionBudget?.active && hasExplicitSessionBudget) {
            state.sessionBudget.startingKamas = Math.min(state.sessionBudget.startingKamas, sessionBudgetLimit.sessionBudgetKamas);
            state.sessionBudget.sessionBudgetKamas = state.sessionBudget.startingKamas;
            state.sessionBudget.maxBudgetKamas = MAX_FM_RUN_BUDGET_KAMAS;
            persistSessionBudget();
        } else if (!state.sessionBudget?.active) {
            const budget = beginSessionBudget({
                budgetKamas: sessionBudgetLimit.sessionBudgetKamas,
                replace: true,
                sessionBudgetSource: sessionBudgetLimit.source
            });
            if (budget.status !== 'budget_started') return commandResult('run_strategy_for_item', budget.status, {
                budget, reason: budget.reason || 'Could not start a session cash budget for this strategy.'
            });
        }

        const definition = request.itemDefinition;
        const picked = await handleInternalRequest({
            ...request, operation: 'set_target', templateId, instanceIndex,
            ...(definition ? { itemDefinition: definition } : {}), targetPercentOfMax
        });
        if (picked.status !== 'target_set') return commandResult('run_strategy_for_item', picked.status, {
            templateId, instanceIndex, target: picked, reason: picked.reason || 'Could not select the current item instance.'
        });
        const itemBudgetId = resolveItemUpBudgetId(request.itemBudgetId, templateId, picked.targetItem.uid);
        if (itemBudgetId?.error) return invalid('run_strategy_for_item', itemBudgetId.error);
        const existingItemBudget = itemUpBudgetLedgerForId(templateId, itemBudgetId);
        const maxItemUpBudgetKamas = request.maxItemUpBudgetKamas === undefined || request.maxItemUpBudgetKamas === null
            ? safeInteger(existingItemBudget?.ledger.maxItemUpBudgetKamas) ?? itemUpBudgetLimit.maxItemUpBudgetKamas
            : itemUpBudgetLimit.maxItemUpBudgetKamas;

        const itemType = safeInteger(picked.targetItem?.type ?? state.target.type);
        const smithmagicMapId = safeInteger(request.smithmagicMapId) ?? ALLISTERIA_BANK_ROUTE.smithmagicMapId;
        if (state.bankOpen || state.marketOpen) return commandResult('run_strategy_for_item', 'exchange_open', {
            bankOpen: state.bankOpen, marketOpen: state.marketOpen,
            reason: 'Close the bank or rune market before starting smithmagic.'
        });
        const currentMapId = safeInteger((await Map.status())?.worldState?.currentMapId);
        if (!state.exchangeOpen && currentMapId !== smithmagicMapId) {
            if (currentMapId !== ALLISTERIA_BANK_ROUTE.marketMapId) return commandResult('run_strategy_for_item', 'map_blocked', {
                currentMapId, smithmagicMapId, reason: 'Strategy requires the confirmed smithmagic map or its known adjacent market map.'
            });
            const transition = await Map.changeMap({
                exitCell: ALLISTERIA_BANK_ROUTE.smithmagicReturnCell,
                targetMapId: smithmagicMapId,
                timeoutMs: Math.min(30000, safeInteger(request.mapTimeoutMs ?? 20000) ?? 20000),
                totalTimeoutMs: safeInteger(request.totalTimeoutMs ?? 600000) ?? 600000
            });
            if (transition?.result?.status !== 'map_changed' || safeInteger(transition?.result?.mapId) !== smithmagicMapId) {
                return commandResult('run_strategy_for_item', 'return_unconfirmed', {
                    transition, reason: `Could not confirm return to smithmagic map ${smithmagicMapId}.`
                });
            }
        }
        if (state.exchangeOpen && currentMapId !== null && currentMapId !== smithmagicMapId) {
            return commandResult('run_strategy_for_item', 'map_blocked', {
                currentMapId, smithmagicMapId, reason: 'The confirmed smithmagic exchange is not on its expected workshop map.'
            });
        }
        let workCell = null;
        if (!state.exchangeOpen || request.interactiveElementId !== undefined ||
            smithmagicToolMatchesItemType(state.lastSmithmagicTool, itemType)) {
            try {
                workCell = await GetTargetWorkCellWithRetries(itemType, {
                    mapId: smithmagicMapId,
                    ...(request.interactiveElementId === undefined ? {} : { interactiveElementId: request.interactiveElementId }),
                    ...(request.interactiveCellId === undefined ? {} : { interactiveCellId: request.interactiveCellId })
                });
            } catch (error) {
                if (!state.exchangeOpen) return commandResult('run_strategy_for_item', 'work_cell_unavailable', {
                    reason: String(error?.message || error)
                });
            }
            if (workCell?.status !== 'work_cell_selected' && !state.exchangeOpen) return commandResult('run_strategy_for_item', 'work_cell_unavailable', {
                workCell, reason: workCell?.reason || 'Could not resolve the smithmagic tool for this item type.'
            });
        }
        if (!state.exchangeOpen) {
            const opened = await handleInternalRequest({
                ...request, operation: 'open_item', templateId, instanceIndex,
                ...(definition ? { itemDefinition: definition } : {}), targetPercentOfMax,
                // Strategy's full runtime may be up to ten minutes; the single
                // tool-open step has a separate 55-second bound.
                totalTimeoutMs: Math.min(55000, safeInteger(request.openTimeoutMs ?? 30000) ?? 30000),
                interactiveElementId: workCell.interactiveElementId,
                interactiveCellId: workCell.interactiveCellId
            });
            if (!['open_confirmed', 'already_open'].includes(opened.status) || !state.exchangeOpen) {
                return commandResult('run_strategy_for_item', opened.status || 'open_failed', {
                    opened, reason: opened.reason || 'The smithmagic exchange did not open.'
                });
            }
        }
        return startStrategy({
            ...request, templateId, instanceIndex, targetPercentOfMax,
            itemBudgetId, maxItemUpBudgetKamas,
            smithmagicMapId,
            ...(safeInteger(request.interactiveElementId ?? workCell?.interactiveElementId ?? state.lastSmithmagicTool?.interactiveElementId) === null ? {} : {
                interactiveElementId: safeInteger(request.interactiveElementId ?? workCell?.interactiveElementId ?? state.lastSmithmagicTool?.interactiveElementId)
            }),
            ...(safeInteger(request.interactiveCellId ?? workCell?.interactiveCellId ?? state.lastSmithmagicTool?.interactiveCellId) === null ? {} : {
                interactiveCellId: safeInteger(request.interactiveCellId ?? workCell?.interactiveCellId ?? state.lastSmithmagicTool?.interactiveCellId)
            }),
            totalTimeoutMs: safeInteger(request.totalTimeoutMs ?? 600000)
        });
    }

    async function closeExchangeForTrainingBatch() {
        if (state.pending) return { status: 'pending', reason: `A ${state.pending.operation} request remains pending.` };
        const stagedCount = Object.keys(state.exchangeItems).length;
        if (!state.exchangeOpen && !state.marketOpen && !state.bankOpen) {
            return stagedCount ? { status: 'exchange_state_inconsistent', reason: 'Exchange rows remain while all exchanges report closed.' } : { status: 'already_closed' };
        }
        const startedAt = Date.now();
        const deadline = startedAt + 20000;
        const sent = await handleInternalRequest({ operation: 'close', ackTimeoutMs: 5000, totalTimeoutMs: 15000, settleDelayMs: 0 });
        if (sent.status === 'already_closed') return { status: stagedCount ? 'exchange_state_inconsistent' : 'already_closed', result: sent };
        if (sent.status !== 'awaiting_server_ack') return { status: sent.status || 'close_failed', result: sent };
        const acknowledgement = await waitForPendingAckWithLateRetries('close', state.pending?.sentAt ?? startedAt, 5000, deadline);
        refreshInventory();
        if (acknowledgement?.result !== 'closed' || state.pending || state.exchangeOpen || state.marketOpen || state.bankOpen ||
            Object.keys(state.exchangeItems).length || state.inventory.stale) {
            return { status: 'close_unconfirmed', acknowledgement, reason: 'The close acknowledgement or returned inventory state was not confirmed.' };
        }
        return { status: 'closed', acknowledgement };
    }

    function trainingBatchEffectId(value, templateId) {
        if (value === undefined || value === null || value === '') return templateId === EXAMPLE_BELT_TEMPLATE_ID ? '7d' : null;
        const normalized = normalizeEffectId(value);
        if (normalized !== null) return normalized;
        const name = String(value).trim().toLowerCase();
        return Object.entries(VERIFIED_EFFECTS).find(([, effect]) => effect.name.toLowerCase() === name)?.[0] ?? null;
    }

    function persistTrainingBatch() {
        const batch = state.trainingBatch;
        Cache.set(TRAINING_BATCH_CACHE_KEY, clone(batch));
        if (!batch?.batchId) return;
        PersistentCache.set(trainingBatchHistoryStorageKey(batch.batchId), {
            version: 1,
            batchId: batch.batchId,
            trainingSessionId: batch.trainingSessionId,
            templateId: batch.templateId,
            targetPercentOfMax: batch.targetPercentOfMax,
            maxItemUpBudgetKamas: batch.maxItemUpBudgetKamas,
            sessionTotalBudgetKamas: batch.sessionTotalBudgetKamas ?? state.sessionBudget?.sessionBudgetKamas ?? state.sessionBudget?.startingKamas ?? null,
            totalTimeoutMs: batch.totalTimeoutMs,
            patternScope: batch.patternScope,
            status: batch.status,
            startedAt: batch.startedAt,
            updatedAt: batch.updatedAt ?? Date.now(),
            finishedAt: batch.finishedAt,
            currentPosition: batch.currentPosition,
            currentItemUid: batch.currentItemUid,
            resumeCount: batch.resumeCount ?? 0,
            resumedAt: batch.resumedAt ?? null,
            strategyOptions: clone(batch.strategyOptions || {}),
            sessionBudget: clone(state.sessionBudget),
            selectedItems: clone(batch.selectedItems || []),
            results: clone(batch.results || []),
            preparation: clone(batch.preparation || null),
            fatalError: batch.fatalError ?? null,
            releasedLegacyItemBudgetIds: clone(batch.releasedLegacyItemBudgetIds || []),
            budgetLocksReleasedAt: batch.budgetLocksReleasedAt ?? null,
            releasedItemBudgetIds: clone(batch.releasedItemBudgetIds || [])
        });
    }

    function trainingStrategyOptions(request = {}) {
        return {
            ...(request.itemDefinition ? { itemDefinition: request.itemDefinition } : {}),
            ...(request.effectIds ? { effectIds: request.effectIds } : {}),
            ...(request.effectPriorities ? { effectPriorities: request.effectPriorities } : {}),
            ...(request.effectWeightOverrides ? { effectWeightOverrides: request.effectWeightOverrides } : {}),
            ...(request.runeWeightOverrides ? { runeWeightOverrides: request.runeWeightOverrides } : {}),
            ...(request.smithmagicMapId === undefined ? {} : { smithmagicMapId: request.smithmagicMapId }),
            ...(request.interactiveElementId === undefined ? {} : { interactiveElementId: request.interactiveElementId }),
            ...(request.interactiveCellId === undefined ? {} : { interactiveCellId: request.interactiveCellId }),
            ...(request.ackTimeoutMs === undefined ? {} : { ackTimeoutMs: request.ackTimeoutMs }),
            ...(request.settleDelayMs === undefined ? {} : { settleDelayMs: request.settleDelayMs }),
            ...(request.maxPods === undefined ? {} : { maxPods: request.maxPods }),
            ...(request.reservePerTier === undefined ? {} : { reservePerTier: request.reservePerTier })
        };
    }

    function trainingBatchResultExists(batch, position, selected) {
        return (batch.results || []).some(result => result.position === position + 1 && result.initialUid === selected.uid);
    }

    function reconcileTrainingBatchItemIdentities(batch) {
        const candidates = itemsForTemplate(batch.templateId);
        if (!candidates.length) return {
            status: 'missing', reason: `No current inventory items match template ${batch.templateId}.`
        };
        for (let index = 0; index < (batch.selectedItems || []).length; index += 1) {
            const selected = batch.selectedItems[index];
            if (trainingBatchResultExists(batch, index, selected)) continue;
            const budgetKey = itemUpBudgetStorageKey(currentServerName(), batch.templateId, selected.itemBudgetId);
            const budgetLedger = PersistentCache.get(budgetKey, null);
            const fallbackFingerprint = selected.currentTargetFingerprint ?? selected.initialFingerprint ??
                (!itemUpBudgetHasConsumedRunes(budgetLedger)
                    ? itemIdentityFingerprint({ templateId: batch.templateId, quantity: 1, stats: selected.startingStats || '' })
                    : null);
            const resolution = resolveItemUpBudgetTarget(
                batch.templateId, selected.itemBudgetId, candidates,
                fallbackFingerprint,
                selected.currentTargetUid ?? selected.uid
            );
            const identityProgressed = itemUpBudgetHasConsumedRunes(budgetLedger) ||
                (safeInteger(budgetLedger?.lastTargetUid) !== null && safeInteger(budgetLedger.lastTargetUid) !== selected.uid);
            if (resolution.status === 'missing' && !identityProgressed) continue;
            if (resolution.status !== 'matched') return {
                status: resolution.status,
                position: index + 1, initialUid: selected.uid, itemBudgetId: selected.itemBudgetId,
                expectedUid: resolution.expectedUid ?? null,
                candidateUids: resolution.candidateUids || candidates.map(item => item.uid),
                reason: resolution.reason || `Could not uniquely reconcile the saved item identity at batch position ${index + 1}.`
            };
            selected.currentTargetUid = resolution.item.uid;
            selected.currentTargetFingerprint = itemIdentityFingerprint(resolution.item);
            selected.identityReconciledAt = Date.now();
            selected.identityReconciliationSource = resolution.source;
        }
        return { status: 'reconciled' };
    }

    function trainingBatchPrepItemCount(batch, templateId, targetPercentOfMax, itemDefinition = null) {
        if ((safeInteger(batch.maxItemUpBudgetKamas) ?? 0) <= 0) return 0;
        let statsTemplate = typeof itemDefinition?.statsTemplate === 'string' ? itemDefinition.statsTemplate : null;
        if (!statsTemplate && templateId === EXAMPLE_BELT_TEMPLATE_ID) statsTemplate = EXAMPLE_BELT_STATS_TEMPLATE;
        if (!statsTemplate && state.target.templateId === templateId) statsTemplate = state.target.statsTemplate;
        if (typeof statsTemplate !== 'string' || !statsTemplate) {
            return (batch.selectedItems || []).filter((selected, index) =>
                !batch.results.some(result => result.position === index + 1 && result.initialUid === selected.uid)).length;
        }
        const effects = parseTemplate(statsTemplate);
        if (!effects.length) return 0;
        let needsWork = 0;
        for (let index = 0; index < (batch.selectedItems || []).length; index += 1) {
            const selected = batch.selectedItems[index];
            if (batch.results.some(result => result.position === index + 1 && result.initialUid === selected.uid)) continue;
            const budgetKey = itemUpBudgetStorageKey(currentServerName(), templateId, selected.itemBudgetId);
            const budgetLedger = PersistentCache.get(budgetKey, null);
            const uid = safeInteger(budgetLedger?.lastTargetUid ?? selected.currentTargetUid ?? selected.uid);
            const item = itemsForTemplate(templateId).find(candidate => candidate.uid === uid);
            if (!item) continue;
            const values = parseCurrentStats(item.stats || '');
            const belowTarget = effects.some(effect => {
                const goal = Math.max(effect.min, Math.ceil(effect.max * targetPercentOfMax / 100));
                return resolveCurrentEffect(templateId, values, effect.effectId).value < goal;
            });
            if (belowTarget) needsWork += 1;
        }
        return needsWork;
    }

    function launchTrainingBatchLoop() {
        const batch = state.trainingBatch;
        trainingBatchRunning = true;
        persistTrainingBatch();
        trainingBatchPromise = Promise.resolve().then(() => runTrainingBatchLoop({
            templateId: batch.templateId,
            targetPercentOfMax: batch.targetPercentOfMax,
            maxItemUpBudgetKamas: batch.maxItemUpBudgetKamas,
            totalTimeoutMs: batch.totalTimeoutMs,
            batchOptions: { strategyOptions: clone(batch.strategyOptions || {}) }
        })).catch(error => {
            const failedBatch = state.trainingBatch;
            failedBatch.status = 'fatal_error';
            failedBatch.fatalError = String(error?.message || error);
            failedBatch.finishedAt = Date.now();
            failedBatch.updatedAt = failedBatch.finishedAt;
            releaseTerminalTrainingBatchBudgetLocks(failedBatch);
            trainingBatchRunning = false;
            trainingBatchPromise = null;
            persistTrainingBatch();
        });
    }

    function trainingBatchView(includeArchives = false) {
        const view = clone(state.trainingBatch);
        if (!includeArchives) return view;
        view.archives = (view.results || []).filter(result => result.archiveKey).map(result => ({
            itemUid: result.initialUid, runId: result.runId, archiveKey: result.archiveKey,
            stats: Cache.get(result.archiveKey, null)
        }));
        return view;
    }

    function trainingBatchFatalState() {
        if (Net.client?.isAlive !== true) return 'The Retro world connection is no longer live.';
        if (state.inventory.stale) return 'Authoritative inventory became stale while the training batch was running.';
        if (state.pending) return `A ${state.pending.operation} request remains pending; the batch cannot safely continue.`;
        if (getMappingInfo().protocolStatus?.verified !== true) return 'The active Retro mapping is no longer verified.';
        return null;
    }

    function trainingBatchFatalRunStatus(status) {
        return new Set([
            'ack_timeout', 'strategy_error', 'stale_effect_snapshot', 'item_up_budget_identity_mismatch',
            'map_blocked', 'return_unconfirmed', 'work_cell_unavailable'
        ]).has(status);
    }

    async function runTrainingForItems(request = {}) {
        if (trainingBatchRunning || prepRunning || buyRunesRunning || optimizationRunning || state.pending) {
            return commandResult('run_training_for_items', 'blocked', { reason: 'Wait for current FM operations to finish before starting the batch.' });
        }
        refreshInventory();
        refreshKamas();
        if (state.inventory.stale || state.kamas === null) return commandResult('run_training_for_items', 'blocked', {
            reason: 'Fresh authoritative inventory and Account stats are required before starting a training batch.'
        });
        if (Net.client?.isAlive !== true || getMappingInfo().protocolStatus?.verified !== true) {
            return commandResult('run_training_for_items', 'blocked', { reason: 'A connected Retro world VM with a verified mapping is required.' });
        }
        const templateId = safeInteger(request.templateId ?? request.itemDefinition?.id ?? state.target.templateId);
        if (templateId === null) return invalid('run_training_for_items', 'templateId or itemDefinition.id is required.');
        const training = trainingSessionId(request.trainingSessionId);
        if (training.error) return invalid('run_training_for_items', training.error);
        const requestedHistory = training.value
            ? PersistentCache.get(trainingBatchHistoryStorageKey(training.value), null) : null;
        const runningHistory = findRunningTrainingBatchHistory();
        if (runningHistory && training.value && runningHistory.batchId !== training.value) {
            return commandResult('run_training_for_items', 'resume_required', {
                batchId: runningHistory.batchId,
                reason: 'An earlier batch is still marked running. Reissue its trainingSessionId to resume it before starting another batch.'
            });
        }
        if (requestedHistory && ['completed', 'fatal_error'].includes(requestedHistory.status)) {
            return commandResult('run_training_for_items', 'session_already_terminal', {
                batchId: requestedHistory.batchId, status: requestedHistory.status,
                reason: 'This trainingSessionId already has a terminal batch record. Use a new trainingSessionId for a new batch.'
            });
        }
        const resumeManifest = runningHistory || (requestedHistory?.status === 'running' ? requestedHistory : null);
        if (resumeManifest && resumeManifest.templateId !== templateId) return invalid(
            'run_training_for_items', 'templateId must match the interrupted batch when resuming its trainingSessionId.');
        const targetPercentOfMax = safeInteger(request.targetPercentOfMax ?? resumeManifest?.targetPercentOfMax ?? DEFAULT_TARGET_PERCENT_OF_MAX);
        if (targetPercentOfMax === null || targetPercentOfMax < MIN_STRATEGY_TARGET_PERCENT_OF_MAX || targetPercentOfMax > 100) {
            return invalid('run_training_for_items', `targetPercentOfMax must be an integer from ${MIN_STRATEGY_TARGET_PERCENT_OF_MAX} through 100.`);
        }
        if (resumeManifest && targetPercentOfMax !== resumeManifest.targetPercentOfMax) {
            return invalid('run_training_for_items', 'targetPercentOfMax must match the interrupted batch when resuming it.');
        }
        const itemUpBudgetLimit = resolveItemUpBudgetLimit(templateId,
            request.maxItemUpBudgetKamas ?? resumeManifest?.maxItemUpBudgetKamas);
        if (itemUpBudgetLimit.error) return invalid('run_training_for_items', itemUpBudgetLimit.error);
        if (resumeManifest && itemUpBudgetLimit.maxItemUpBudgetKamas !== resumeManifest.maxItemUpBudgetKamas) {
            return invalid('run_training_for_items', 'maxItemUpBudgetKamas must match the interrupted batch when resuming it.');
        }
        const resumedSessionBudgetKamas = resumeManifest
            ? safeInteger(resumeManifest.sessionTotalBudgetKamas ?? resumeManifest.sessionBudgetKamas ??
                resumeManifest.sessionBudget?.sessionBudgetKamas ?? resumeManifest.sessionBudget?.startingKamas)
            : null;
        const hasExplicitSessionBudget = request.sessionBudgetKamas !== undefined || request.budgetKamas !== undefined;
        if (resumeManifest && resumedSessionBudgetKamas === null) {
            return commandResult('run_training_for_items', 'blocked', {
                batchId: resumeManifest.batchId,
                reason: 'The interrupted batch session cash cap was not saved; it was not reset.'
            });
        }
        if (resumeManifest && hasExplicitSessionBudget) {
            const requestedSessionBudgetKamas = request.sessionBudgetKamas !== undefined
                ? safeInteger(request.sessionBudgetKamas) : safeInteger(request.budgetKamas);
            const otherSessionBudgetKamas = request.sessionBudgetKamas !== undefined && request.budgetKamas !== undefined
                ? safeInteger(request.budgetKamas) : requestedSessionBudgetKamas;
            if (requestedSessionBudgetKamas === null || otherSessionBudgetKamas !== requestedSessionBudgetKamas ||
                requestedSessionBudgetKamas !== resumedSessionBudgetKamas) {
                return invalid('run_training_for_items', 'sessionBudgetKamas must match the interrupted batch when resuming it.');
            }
        }
        if (request.patternScope !== undefined && !['profession', 'item'].includes(request.patternScope)) {
            return invalid('run_training_for_items', 'patternScope must be profession or item.');
        }
        const patternScope = request.patternScope ?? resumeManifest?.patternScope ?? 'profession';
        if (resumeManifest && patternScope !== resumeManifest.patternScope) {
            return invalid('run_training_for_items', 'patternScope must match the interrupted batch when resuming it.');
        }
        const savedTotalTimeoutMs = safeInteger(resumeManifest?.totalTimeoutMs) ?? 600000;
        const totalTimeoutMs = safeInteger(request.totalTimeoutMs ?? savedTotalTimeoutMs);
        if (totalTimeoutMs === null || totalTimeoutMs < 60000 || totalTimeoutMs > 600000) {
            return invalid('run_training_for_items', 'totalTimeoutMs must be between 60000 and 600000 ms (10 minutes maximum).');
        }
        if (resumeManifest && totalTimeoutMs !== savedTotalTimeoutMs) {
            return invalid('run_training_for_items', 'totalTimeoutMs must match the interrupted batch when resuming it.');
        }
        if (resumeManifest) {
            const resumedItems = resumeManifest.selectedItems || [];
            const suppliedCount = request.itemCount ?? request.count;
            if (!resumedItems.length || (suppliedCount !== undefined && safeInteger(suppliedCount) !== resumedItems.length)) {
                return invalid('run_training_for_items', 'itemCount must match the interrupted batch when resuming it.');
            }
            if (Array.isArray(request.itemUids)) {
                const savedUids = resumedItems.map(item => safeInteger(item.uid)).sort((a, b) => a - b);
                const requestedUids = request.itemUids.map(safeInteger).sort((a, b) => a - b);
                if (requestedUids.length !== savedUids.length || requestedUids.some((uid, index) => uid !== savedUids[index])) {
                    return invalid('run_training_for_items', 'itemUids must match the interrupted batch when resuming it.');
                }
            }
            const savedSessionBudget = resumeManifest.sessionBudget;
            if (savedSessionBudget?.active) {
                state.sessionBudget = clone(savedSessionBudget);
                state.sessionBudget.maxBudgetKamas = MAX_FM_RUN_BUDGET_KAMAS;
                state.sessionBudget.maxRuneUnitPrice = MAX_RUNE_UNIT_PRICE;
                state.sessionBudget.maxMarketTotalPriceByUnits = clone(MARKET_TOTAL_PRICE_CAPS);
            }
            if (!state.sessionBudget?.active) return commandResult('run_training_for_items', 'blocked', {
                batchId: resumeManifest.batchId,
                reason: 'The interrupted batch Session Total Budget could not be restored safely; its cap and spend were not reset.'
            });
            state.trainingBatch = clone(resumeManifest);
            state.trainingBatch.status = 'running';
            state.trainingBatch.finishedAt = null;
            state.trainingBatch.fatalError = null;
            state.trainingBatch.totalTimeoutMs = totalTimeoutMs;
            state.trainingBatch.sessionTotalBudgetKamas = resumedSessionBudgetKamas;
            state.trainingBatch.resumeCount = (safeInteger(state.trainingBatch.resumeCount) ?? 0) + 1;
            state.trainingBatch.resumedAt = Date.now();
            state.trainingBatch.updatedAt = state.trainingBatch.resumedAt;
            state.trainingBatch.strategyOptions ||= trainingStrategyOptions(request);
            const identityReconciliation = reconcileTrainingBatchItemIdentities(state.trainingBatch);
            if (identityReconciliation.status !== 'reconciled') {
                state.trainingBatch.status = 'fatal_error';
                state.trainingBatch.fatalError = identityReconciliation.reason;
                state.trainingBatch.identityReconciliation = clone(identityReconciliation);
                state.trainingBatch.finishedAt = Date.now();
                releaseTerminalTrainingBatchBudgetLocks(state.trainingBatch);
                state.trainingBatch.updatedAt = Date.now();
                persistTrainingBatch();
                return commandResult('run_training_for_items', 'fatal_error', {
                    batchId: state.trainingBatch.batchId,
                    identityReconciliation: clone(identityReconciliation),
                    reason: state.trainingBatch.fatalError
                });
            }
            launchTrainingBatchLoop();
            return commandResult('run_training_for_items', 'training_started', {
                startedAt: state.trainingBatch.startedAt, batchId: state.trainingBatch.batchId,
                trainingSessionId: state.trainingBatch.trainingSessionId, templateId,
                itemCount: resumedItems.length, targetPercentOfMax,
                sessionTotalBudgetKamas: resumedSessionBudgetKamas,
                maxItemUpBudgetKamas: itemUpBudgetLimit.maxItemUpBudgetKamas,
                currentPosition: state.trainingBatch.currentPosition, resumed: true,
                items: state.trainingBatch.selectedItems.map(item => ({
                    uid: item.currentTargetUid ?? item.uid, initialUid: item.uid,
                    itemBudgetId: item.itemBudgetId,
                    identityFingerprintMatched: item.identityReconciliationSource === 'fingerprint'
                })),
                sessionBudget: sessionBudgetView()
            });
        }
        const candidates = itemsForTemplate(templateId);
        if (!candidates.length) return commandResult('run_training_for_items', 'needs_item', { templateId, reason: 'No current item instances match the requested template.' });
        const suppliedUids = request.itemUids;
        let selected;
        let sortEffectId = null;
        if (suppliedUids !== undefined) {
            if (!Array.isArray(suppliedUids) || !suppliedUids.length || suppliedUids.length > 20 ||
                suppliedUids.some(uid => safeInteger(uid) === null) ||
                new Set(suppliedUids.map(safeInteger)).size !== suppliedUids.length) {
                return invalid('run_training_for_items', 'itemUids must be a non-empty array of up to 20 unique current item UIDs.');
            }
            selected = suppliedUids.map(uid => candidates.find(item => item.uid === safeInteger(uid)));
            if (selected.some(item => !item)) return commandResult('run_training_for_items', 'needs_item', {
                templateId, itemUids: suppliedUids, reason: 'One or more requested UIDs are not current inventory items.'
            });
            const requestedCount = request.itemCount === undefined && request.count === undefined
                ? selected.length : safeInteger(request.itemCount ?? request.count);
            if (requestedCount !== selected.length) {
                return invalid('run_training_for_items', 'itemCount must match itemUids.length when explicit UIDs are supplied.');
            }
        } else {
            const itemCount = safeInteger(request.itemCount ?? request.count ?? 1);
            if (itemCount === null || itemCount < 1 || itemCount > 20 || itemCount > candidates.length) {
                return commandResult('run_training_for_items', 'needs_item_selection', {
                    templateId, candidateCount: candidates.length, requestedCount: itemCount,
                    reason: 'itemCount must be from 1 to 20 and no greater than the current candidate count.'
                });
            }
            sortEffectId = trainingBatchEffectId(request.sortByEffectId ?? request.sortBy, templateId);
            if ((request.sortByEffectId !== undefined || request.sortBy !== undefined) && sortEffectId === null) {
                return invalid('run_training_for_items', 'sortByEffectId must be a verified effect ID or effect name.');
            }
            const sortDirection = String(request.sortDirection ?? 'asc').toLowerCase();
            if (!['asc', 'desc'].includes(sortDirection)) return invalid('run_training_for_items', 'sortDirection must be asc or desc.');
            const ranked = candidates.map((item, index) => {
                const values = parseCurrentStats(item.stats || '');
                const resolved = sortEffectId === null ? null : resolveCurrentEffect(templateId, values, sortEffectId);
                return { item, index, sortValue: resolved ? resolved.value : null };
            });
            if (sortEffectId !== null) ranked.sort((left, right) => {
                const delta = left.sortValue - right.sortValue;
                return (sortDirection === 'asc' ? delta : -delta) || left.index - right.index;
            });
            selected = ranked.slice(0, itemCount).map(row => row.item);
        }

        const sessionBudgetLimit = resolveSessionBudgetKamas(request,
            itemUpBudgetLimit.maxItemUpBudgetKamas * selected.length);
        if (sessionBudgetLimit.error) return invalid('run_training_for_items', sessionBudgetLimit.error);
        const sessionBudget = beginSessionBudget({
            budgetKamas: sessionBudgetLimit.sessionBudgetKamas, replace: true,
            sessionBudgetSource: sessionBudgetLimit.source,
            itemUpBudgetKamas: itemUpBudgetLimit.maxItemUpBudgetKamas, itemCount: selected.length
        });
        if (sessionBudget.status !== 'budget_started') return commandResult('run_training_for_items', sessionBudget.status, {
            sessionBudget, reason: sessionBudget.reason || 'Could not start the new training session cash cap.'
        });

        const startedAt = Date.now();
        const batchId = training.value || `FM_Training-${templateId}-${startedAt}`;
        const prefix = request.itemBudgetIdPrefix === undefined ? batchId : request.itemBudgetIdPrefix;
        if (typeof prefix !== 'string' || !prefix.trim() || prefix.trim().length > 100) {
            return invalid('run_training_for_items', 'itemBudgetIdPrefix must be a non-empty string of at most 100 characters.');
        }
        const releasedLegacyItemBudgetIds = releaseLegacyCompletedBatchBudgetLocks(templateId, candidates, selected, batchId)
            .map(lock => lock.itemBudgetId);
        const batchItems = selected.map(item => {
            const suffix = `:${templateId}:${item.uid}`;
            const stablePrefix = prefix.trim().slice(0, Math.max(1, 128 - suffix.length));
            const values = parseCurrentStats(item.stats || '');
            const sortValue = sortEffectId === null ? null : resolveCurrentEffect(templateId, values, sortEffectId).value;
            return {
                uid: item.uid, templateId, startingStats: item.stats, sortValue,
                initialFingerprint: itemIdentityFingerprint(item),
                currentTargetUid: item.uid, currentTargetFingerprint: itemIdentityFingerprint(item),
                itemBudgetId: `${stablePrefix}${suffix}`,
                status: 'pending', runId: null, finalUid: null, archiveKey: null
            };
        });
        const strategyOptions = trainingStrategyOptions(request);
        state.trainingBatch = {
            version: 1, status: 'running', batchId, trainingSessionId: batchId,
            templateId, targetPercentOfMax, maxItemUpBudgetKamas: itemUpBudgetLimit.maxItemUpBudgetKamas,
            sessionTotalBudgetKamas: sessionBudgetLimit.sessionBudgetKamas,
            patternScope, totalTimeoutMs, sortEffectId: sortEffectId === null ? null : `0x${sortEffectId}`,
            sortDirection: String(request.sortDirection ?? 'asc').toLowerCase(),
            startedAt, finishedAt: null, currentPosition: 0, currentItemUid: null,
            selectedItems: batchItems, results: [], preparation: null, fatalError: null,
            releasedLegacyItemBudgetIds, strategyOptions, resumeCount: 0
        };
        launchTrainingBatchLoop();
        return commandResult('run_training_for_items', 'training_started', {
            startedAt, batchId, trainingSessionId: batchId, templateId,
            itemCount: batchItems.length, targetPercentOfMax,
            sessionTotalBudgetKamas: sessionBudgetLimit.sessionBudgetKamas,
            maxItemUpBudgetKamas: itemUpBudgetLimit.maxItemUpBudgetKamas,
            items: batchItems.map(item => ({ uid: item.uid, startingStats: item.startingStats, sortValue: item.sortValue, itemBudgetId: item.itemBudgetId })),
            sessionBudget: sessionBudgetView()
        });
    }

    async function runTrainingBatchLoop({ templateId, targetPercentOfMax, maxItemUpBudgetKamas, totalTimeoutMs, batchOptions }) {
        const batch = state.trainingBatch;
        const saveBatch = () => {
            batch.updatedAt = Date.now();
            persistTrainingBatch();
        };
        try {
            if (!batch.preparation || batch.preparation.status === 'running' || batch.preparation.status === 'interrupted') {
                const prepItemCount = trainingBatchPrepItemCount(batch, templateId, targetPercentOfMax,
                    batchOptions.strategyOptions?.itemDefinition);
                const prepStartedAt = Date.now();
                if (prepItemCount === 0) {
                    batch.preparation = {
                        status: 'skipped', startedAt: prepStartedAt, finishedAt: Date.now(), itemCount: 0,
                        reason: (safeInteger(batch.maxItemUpBudgetKamas) ?? 0) <= 0
                            ? 'No rune stock is needed when the batch item-up budget is zero.'
                            : 'Every unfinished selected item already meets the requested target.'
                    };
                    saveBatch();
                } else {
                    const prepRequest = {
                        ...batchOptions.strategyOptions, templateId, itemCount: prepItemCount,
                        targetPercentOfMax, totalTimeoutMs
                    };
                    batch.preparation = {
                        status: 'running', startedAt: prepStartedAt, finishedAt: null,
                        request: { templateId, itemCount: prepItemCount, targetPercentOfMax }
                    };
                    saveBatch();
                    const preparation = await runRuneStockFor({ ...prepRequest, dryRun: false });
                    batch.preparation = {
                        ...clone(preparation), startedAt: prepStartedAt, finishedAt: Date.now(),
                        request: { templateId, itemCount: prepItemCount, targetPercentOfMax }
                    };
                    saveBatch();
                }
            }
            for (let position = 0; position < batch.selectedItems.length; position++) {
                const selected = batch.selectedItems[position];
                batch.currentPosition = position + 1;
                batch.currentItemUid = selected.uid;
                saveBatch();
                const priorResult = batch.results.find(result => result.position === position + 1 && result.initialUid === selected.uid);
                if (priorResult) {
                    selected.status = priorResult.status;
                    selected.runId = priorResult.runId ?? selected.runId ?? null;
                    selected.finalUid = priorResult.finalUid ?? selected.finalUid ?? null;
                    selected.archiveKey = priorResult.archiveKey ?? selected.archiveKey ?? null;
                    continue;
                }
                const fatalBefore = trainingBatchFatalState();
                if (fatalBefore) {
                    batch.status = 'fatal_error';
                    batch.fatalError = fatalBefore;
                    break;
                }
                const beforeClose = await closeExchangeForTrainingBatch();
                if (!['closed', 'already_closed'].includes(beforeClose.status)) {
                    batch.status = 'fatal_error';
                    batch.fatalError = beforeClose.reason || `Could not clear exchanges before item ${selected.uid}.`;
                    break;
                }
                refreshInventory();
                if (state.inventory.stale) {
                    batch.status = 'fatal_error';
                    batch.fatalError = 'Inventory became stale while resolving the next training UID.';
                    break;
                }
                const candidates = itemsForTemplate(templateId);
                const budgetKey = itemUpBudgetStorageKey(currentServerName(), templateId, selected.itemBudgetId);
                const budgetLedger = PersistentCache.get(budgetKey, null);
                const fallbackFingerprint = selected.currentTargetFingerprint ?? selected.initialFingerprint ??
                    (!itemUpBudgetHasConsumedRunes(budgetLedger)
                        ? itemIdentityFingerprint({ templateId, quantity: 1, stats: selected.startingStats || '' })
                        : null);
                const identity = resolveItemUpBudgetTarget(templateId, selected.itemBudgetId, candidates,
                    fallbackFingerprint, selected.currentTargetUid ?? selected.uid);
                const instanceIndex = identity.status === 'matched'
                    ? candidates.findIndex(item => item.uid === identity.item.uid) : -1;
                if (instanceIndex < 0) {
                    if (identity.status === 'ambiguous' || (budgetLedger &&
                        (itemUpBudgetHasConsumedRunes(budgetLedger) ||
                            (safeInteger(budgetLedger.lastTargetUid) !== null && safeInteger(budgetLedger.lastTargetUid) !== selected.uid)))) {
                        batch.status = 'fatal_error';
                        batch.fatalError = identity.reason ||
                            `The interrupted item budget ${selected.itemBudgetId} cannot be safely mapped to a current inventory UID (saved UID ${identity.expectedUid ?? budgetLedger?.lastTargetUid ?? 'unknown'}).`;
                        break;
                    }
                    const archiveKey = `${TRAINING_BATCH_ARCHIVE_PREFIX}${encodeURIComponent(batch.batchId)}:${selected.uid}:item-missing-${Date.now()}`;
                    const stats = getStats({ stage: 'all' });
                    Cache.set(archiveKey, stats);
                    const missing = {
                        position: position + 1, initialUid: selected.uid, startingStats: selected.startingStats,
                        itemBudgetId: selected.itemBudgetId, status: 'item_missing',
                        reason: 'The requested starting UID is not present in fresh authoritative inventory.', archiveKey
                    };
                    batch.results.push(missing);
                    selected.status = missing.status;
                    selected.archiveKey = archiveKey;
                    saveBatch();
                    continue;
                }

                selected.currentTargetUid = candidates[instanceIndex].uid;
                selected.currentTargetFingerprint = itemIdentityFingerprint(candidates[instanceIndex]);
                selected.status = 'running';
                saveBatch();

                const started = await runStrategyForItem({
                    ...batchOptions.strategyOptions, templateId, instanceIndex,
                    targetPercentOfMax, maxItemUpBudgetKamas,
                    itemBudgetId: selected.itemBudgetId,
                    trainingSessionId: batch.trainingSessionId,
                    patternScope: batch.patternScope,
                    totalTimeoutMs
                }, true);
                if (started.status !== 'strategy_started') {
                    const stats = getStats({ stage: 'all' });
                    const archiveKey = `${TRAINING_BATCH_ARCHIVE_PREFIX}${encodeURIComponent(batch.batchId)}:${selected.uid}:start-${Date.now()}`;
                    Cache.set(archiveKey, stats);
                    const startResult = {
                        position: position + 1, initialUid: selected.uid, startingStats: selected.startingStats,
                        itemBudgetId: selected.itemBudgetId, status: started.status || 'start_failed',
                        reason: started.reason || null, runId: started.runId || null,
                        archiveKey, startResponse: clone(started)
                    };
                    batch.results.push(startResult);
                    selected.status = startResult.status;
                    selected.archiveKey = archiveKey;
                    saveBatch();
                    const fatal = trainingBatchFatalState();
                    if (fatal || trainingBatchFatalRunStatus(startResult.status)) {
                        batch.status = 'fatal_error';
                        batch.fatalError = fatal || startResult.reason || `Fatal strategy start status '${startResult.status}'.`;
                        break;
                    }
                    const cleanup = await closeExchangeForTrainingBatch();
                    if (!['closed', 'already_closed'].includes(cleanup.status)) {
                        batch.status = 'fatal_error';
                        batch.fatalError = cleanup.reason || `Could not clear exchanges after item ${selected.uid} failed to start.`;
                        saveBatch();
                        break;
                    }
                    continue;
                }

                selected.runId = started.runId;
                saveBatch();
                const completion = strategyCompletionPromise;
                if (!completion) {
                    batch.status = 'fatal_error';
                    batch.fatalError = 'The persistent strategy completion signal was missing.';
                    break;
                }
                await completion;
                const stats = getStats({ stage: 'strategy' });
                const envelope = stats.strategy?.result || stats.strategy || {};
                const result = envelope.result || envelope;
                const runId = result.runId || started.runId;
                const archiveKey = `${TRAINING_BATCH_ARCHIVE_PREFIX}${encodeURIComponent(batch.batchId)}:${selected.uid}:${runId}`;
                Cache.set(archiveKey, stats);
                const itemBudget = result.itemUpBudget || stats.controller?.itemUpBudget || null;
                const row = {
                    position: position + 1, initialUid: selected.uid,
                    finalUid: itemBudget?.lastTargetUid ?? state.itemUpBudget?.lastTargetUid ?? selected.uid,
                    startingStats: selected.startingStats, itemBudgetId: selected.itemBudgetId,
                    runId, status: result.status || envelope.status || 'unknown', reason: result.reason || null,
                    attemptCount: Array.isArray(result.attempts) ? result.attempts.length : 0,
                    targetPercentOfMax, itemUpBudget: clone(itemBudget),
                    finalEffects: clone(result.finalPlan?.effects || []), archiveKey
                };
                batch.results.push(row);
                selected.status = row.status;
                selected.runId = runId;
                selected.finalUid = row.finalUid;
                selected.currentTargetUid = row.finalUid;
                const finalItem = itemsForTemplate(templateId).find(item => item.uid === safeInteger(row.finalUid));
                selected.currentTargetFingerprint = itemIdentityFingerprint(finalItem) ?? itemBudget?.lastTargetFingerprint ??
                    selected.currentTargetFingerprint ?? null;
                selected.archiveKey = archiveKey;
                saveBatch();

                const fatalAfterRun = trainingBatchFatalState();
                if (fatalAfterRun || trainingBatchFatalRunStatus(row.status)) {
                    batch.status = 'fatal_error';
                    batch.fatalError = fatalAfterRun || row.reason || `Unsafe strategy result '${row.status}' for UID ${selected.uid}.`;
                    break;
                }
                const cleanup = await closeExchangeForTrainingBatch();
                row.exchangeCleanup = cleanup.status;
                if (!['closed', 'already_closed'].includes(cleanup.status)) {
                    batch.status = 'fatal_error';
                    batch.fatalError = cleanup.reason || `Could not close the exchange after item ${selected.uid}.`;
                    saveBatch();
                    break;
                }
                saveBatch();
            }
            if (batch.status !== 'fatal_error') {
                const finalCleanup = await closeExchangeForTrainingBatch();
                if (!['closed', 'already_closed'].includes(finalCleanup.status)) {
                    batch.status = 'fatal_error';
                    batch.fatalError = finalCleanup.reason || `Could not safely clear the final exchange (${finalCleanup.status}).`;
                } else {
                    batch.status = 'completed';
                }
            }
        } catch (error) {
            batch.status = 'fatal_error';
            batch.fatalError = String(error?.message || error);
        } finally {
            batch.finishedAt = Date.now();
            batch.updatedAt = batch.finishedAt;
            if (['completed', 'fatal_error'].includes(batch.status)) {
                releaseTerminalTrainingBatchBudgetLocks(batch);
                batch.updatedAt = Date.now();
            }
            trainingBatchRunning = false;
            trainingBatchPromise = null;
            persistTrainingBatch();
        }
        return commandResult('run_training_for_items_result', batch.status, trainingBatchView(false));
    }

    function getStats(request = {}) {
        const stage = String(request.stage ?? 'all').toLowerCase();
        if (!['all', 'prep', 'strategy', 'training'].includes(stage)) return invalid('get_stats', 'stage must be all, prep, strategy, or training.');
        refreshInventory();
        const status = getStatus();
        const world = cachedWorldState();
            const currentPlan = state.selectedItemUid !== null ? planResult({ patternScope: state.target.patternScope ?? 'profession' }) : null;
        const strategy = optimizationRunning ? strategyResult() :
            state.lastStrategyResult ? commandResult('strategy_result', 'completed', { result: clone(state.lastStrategyResult) }) :
                commandResult('strategy_result', 'not_started');
        return commandResult('get_stats', 'complete', {
            stage,
            controller: status,
            characterStats: clone(world?.character?.stats ?? null),
            statsObservedAt: safeInteger(world?.character?.statsObservedAt),
            itemInstances: state.inventory.items.map(item => clone(item)),
            currentPlan,
            preparation: clone(state.preparation),
            strategy,
            trainingBatch: trainingBatchView(stage === 'training' || request.includeTrainingData === true),
            strategyKnowledge: strategyPatternView(request.includeTrainingData === true),
            bankStorage: {
                open: state.bankOpen,
                sessionId: state.bankSessionId,
                observedAt: state.bankStorageListObservedAt,
                inventoryKnown: state.bankInventoryKnown,
                inventoryObservedAt: state.bankInventoryObservedAt,
                snapshotCurrent: state.bankOpen && state.bankStorageSessionId === state.bankSessionId &&
                    state.bankStorageListObservedAt !== null,
                itemCount: state.bankItems.length,
                items: state.bankItems.map(item => clone(item)),
                runes: state.bankItems.filter(item => RUNE_CATALOG[item.templateId])
                    .map(item => ({ templateId: item.templateId, quantity: item.quantity }))
            }
        });
    }

    async function handleRequest(request) {
        const operation = request?.operation;
        if (operation === 'run_prep_for_item') return runPrepForItem(request);
        if (operation === 'run_strategy_for_item') return runStrategyForItem(request);
        if (operation === 'run_training_for_items') return runTrainingForItems(request);
        if (operation === 'get_stats') return getStats(request);
        return invalid(operation || null, 'The FM agent interface accepts only run_prep_for_item, run_strategy_for_item, run_training_for_items, and get_stats.');
    }

    function getStatus() {
        refreshInventory();
        const { mappings, protocolStatus, protocol } = getMappingInfo();
        const targetCandidates = itemsForTemplate(state.target.templateId);
        const selected = selectedTargetItem();
        const selectedWeightModel = selected ? itemWeightModel(selected) : null;
        const routeAuthorization = {};
        for (const operation of ['open_belt', 'open_item', 'open_zaapi', 'use_subway', 'open_bank_dialog', 'reply_bank_dialog', 'deposit_bank', 'withdraw_bank', 'put_item', 'put_rune', 'remove_item', 'fuse_once', 'close', 'open_market', 'market_type_list', 'market_items_list', 'market_average_price', 'buy_rune']) {
            routeAuthorization[operation] = routeStatus(operation);
        }
        const relevantTemplateIds = [...new Set([state.target.templateId, ...Object.keys(RUNE_CATALOG).map(Number), ...Object.keys(UNRESOLVED_RUNE_TEMPLATES).map(Number)])];
        const currentUidsByTemplateId = {};
        for (const templateId of relevantTemplateIds) {
            currentUidsByTemplateId[String(templateId)] = itemsForTemplate(templateId).map(item => ({ uid: item.uid, quantity: item.quantity, position: item.position }));
        }
        const targetPercentOfMax = safeInteger(state.target.targetPercentOfMax) ?? DEFAULT_TARGET_PERCENT_OF_MAX;
        const templateEffects = targetTemplateEffects().map(effect => {
            const verified = VERIFIED_EFFECTS[effect.effectId];
            const resolved = selected ? resolveCurrentEffect(selected.templateId, parseCurrentStats(selected.stats), effect.effectId) : null;
            const targetEffectPresent = selected ? !resolved.absent : null;
            return {
                effectId: `0x${effect.effectId}`,
                name: verified?.name || null,
                min: effect.min, max: effect.max,
                goal: Math.max(effect.min, Math.ceil(effect.max * targetPercentOfMax / 100)),
                ...(selected ? { current: resolved.value, sourceEffectId: resolved.sourceEffectId ? `0x${resolved.sourceEffectId}` : null } : {}),
                weightPerPoint: Number.isFinite(state.target.effectWeightOverrides?.[effect.effectId])
                    ? state.target.effectWeightOverrides[effect.effectId]
                    : (verified && Number.isFinite(verified.weightPerPoint) ? verified.weightPerPoint : null),
                mapping: verified ? (targetEffectPresent === false ? 'catalog_verified_default_zero' :
                    resolved?.sourceEffectId && resolved.sourceEffectId !== effect.effectId ? 'catalog_verified_item_alias' : 'catalog_verified') : 'unresolved',
                ...(verified && targetEffectPresent === false ? { note: 'This effect is part of the items.json template but absent from this instance; current instance value is zero.' } : {}),
                ...(effect.effectId === '79' && resolved?.sourceEffectId === '70' ? { note: 'This Rasboulaire instance encodes its confirmed damage line as live effect 0x70; it counts toward catalog damage 0x79 for this template only.' } : {}),
                ...(verified && !Number.isFinite(verified.weightPerPoint) ? { weightStatus: 'unresolved' } : { weightStatus: verified ? 'known' : 'unresolved' })
            };
        });
        const unresolvedEffectIds = templateEffects.filter(effect => !['catalog_verified', 'catalog_verified_default_zero', 'catalog_verified_item_alias'].includes(effect.mapping)).map(effect => effect.effectId);
        const unresolvedWeightEffectIds = templateEffects.filter(effect => effect.weightStatus === 'unresolved').map(effect => effect.effectId);
        return commandResult('status', 'ready', {
            game: Environment.GAME_ID === GAME_ID && Net.client?.type === 'world' ? 'dofus-retro-world' : 'blocked_wrong_runtime',
            connected: Net.client?.isAlive === true,
            serverContext: currentServerName(),
            serverRunePrices: serverRunePriceView(),
            itemUpBudgetPolicy: {
                defaultMaximumKamas: DEFAULT_MAX_ITEM_UP_BUDGET_KAMAS,
                targetTemplateDefaultKamas: itemUpBudgetDefaultKamas(state.target.templateId),
                configuredTemplateDefaultsKamas: clone(DEFAULT_ITEM_UP_BUDGET_KAMAS_BY_TEMPLATE_ID),
                perRunOverrideAllowed: true
            },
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
                podCapacity: inventoryPodSnapshot(),
                lastPurchasePodCapacityCheck: state.lastPodCapacityCheck ? clone(state.lastPodCapacityCheck) : null,
                targetTemplateId: state.target.templateId,
                targetCandidateCount: targetCandidates.length,
                currentUidsByTemplateId,
                runeQuantities: runeQuantities()
            },
            target: { ...state.target, selectedItem: selected ? { uid: selected.uid, templateId: selected.templateId, type: selected.type, level: selected.level, stats: selected.stats } : null },
            weights: {
                profile: STRATEGY_WEIGHT_PROFILE_VERSION,
                item: selectedWeightModel,
                reliquatEstimate: state.reliquatEstimate,
                reliquatConfidence: state.reliquatConfidence,
                lastSnapshot: state.lastWeightSnapshot ? clone(state.lastWeightSnapshot) : null
            },
            exchangeOpen: state.exchangeOpen,
            marketOpen: state.marketOpen,
            bank: {
                open: state.bankOpen,
                dialogOpen: state.bankDialogOpen,
                storageItemCount: state.bankItems.length,
                storageObservedAt: state.bankStorageListObservedAt,
                inventoryKnown: state.bankInventoryKnown,
                inventoryObservedAt: state.bankInventoryObservedAt,
                runeQuantities: Object.fromEntries(state.bankItems.filter(item => RUNE_CATALOG[item.templateId])
                    .map(item => [String(item.templateId), (state.bankItems.filter(candidate => candidate.templateId === item.templateId)
                        .reduce((sum, candidate) => sum + Math.max(0, safeInteger(candidate.quantity) ?? 0), 0))])),
                dialogQuestion: state.bankQuestion ? clone(state.bankQuestion) : null
            },
            market: {
                dailyVisits: marketVisitView(),
                mapId: state.marketMapId,
                typeId: state.marketTypeId,
                listedTemplateIds: state.marketTypeTemplates.slice(),
                itemListings: state.marketListings ? clone(state.marketListings) : null,
                averagePrice: state.marketAveragePrice ? clone(state.marketAveragePrice) : null,
                lastServerMovement: state.marketServerMovement ? clone(state.marketServerMovement) : null,
                lastPurchase: state.lastMarketPurchase ? clone(state.lastMarketPurchase) : null,
                unresolvedPurchases: state.unresolvedMarketPurchases.map(item => clone(item)),
                hardMaxRuneUnitPrice: MAX_RUNE_UNIT_PRICE,
                maxBundleTotalPriceByUnits: clone(MARKET_TOTAL_PRICE_CAPS),
                maxUnitPriceByTemplateId: Object.fromEntries(Object.keys(RUNE_CATALOG).map(templateId => [templateId, MARKET_UNIT_PRICE_CAPS[templateId] ?? MAX_RUNE_UNIT_PRICE])),
                smithmagicMapId: state.smithMagicMapId,
                lastSmithmagicTool: state.lastSmithmagicTool ? clone(state.lastSmithmagicTool) : null,
                returnRoute: state.marketRoute ? clone(state.marketRoute) : null
            },
            optimizationRunning,
            trainingBatchRunning,
            trainingBatch: state.trainingBatch ? {
                status: state.trainingBatch.status, batchId: state.trainingBatch.batchId,
                currentPosition: state.trainingBatch.currentPosition,
                itemCount: state.trainingBatch.selectedItems?.length ?? 0,
                resultCount: state.trainingBatch.results?.length ?? 0,
                sessionTotalBudgetKamas: state.trainingBatch.sessionTotalBudgetKamas ?? null,
                maxItemUpBudgetKamas: state.trainingBatch.maxItemUpBudgetKamas ?? null,
                fatalError: state.trainingBatch.fatalError
            } : null,
            buyRunesRunning,
            runeFuseDelay: state.runeFuseWindow ? {
                templateId: state.runeFuseWindow.templateId,
                quantity: state.runeFuseWindow.quantity,
                sampledDelayMs: state.runeFuseWindow.delayMs,
                elapsedMs: Date.now() - state.runeFuseWindow.acknowledgedAt,
                remainingMs: Math.max(0, state.runeFuseWindow.notBefore - Date.now())
            } : null,
            lastRuneFuseDelayMs: state.lastRuneFuseDelayMs,
            sessionBudget: sessionBudgetView(),
            itemUpBudget: state.itemUpBudget ? clone(state.itemUpBudget) : null,
            exchangeItems: Object.values(state.exchangeItems),
            routeAuthorization,
            catalog: {
                itemTemplateId: state.target.templateId, itemName: state.target.name, itemType: state.target.type, statsTemplate: state.target.statsTemplate, effects: templateEffects, unresolvedEffectIds,
                unresolvedWeightEffectIds,
                unresolvedRunes: Object.entries(UNRESOLVED_RUNE_TEMPLATES).map(([templateId, reason]) => ({ templateId: Number(templateId), reason }))
            },
            pending: state.pending ? clone(state.pending) : null,
            lastAcknowledgement: state.lastAcknowledgement ? clone(state.lastAcknowledgement) : null,
            lastOutcome: state.lastOutcome ? clone(state.lastOutcome) : null,
            lastCraftPacket: state.lastCraftPacket ? clone(state.lastCraftPacket) : null,
            lastUidReplacement: state.lastUidReplacement ? clone(state.lastUidReplacement) : null,
            replacementWatch: state.replacementWatch ? clone(state.replacementWatch) : null,
            lastEvidence: state.lastEvidence ? clone(state.lastEvidence) : null,
            lastOptimization: state.lastOptimization ? clone(state.lastOptimization) : null,
            lastBuyRunes: state.lastBuyRunes ? clone(state.lastBuyRunes) : null,
            lastBuyRunesBatch: state.lastBuyRunesBatch ? clone(state.lastBuyRunesBatch) : null,
            lastBankWithdrawal: state.lastBankWithdrawal ? clone(state.lastBankWithdrawal) : null,
            recentHistory: state.history.slice(-10)
        });
    }

    Agent.onRequest(handleRequest);

    Cache.set('retro_fm_controller', { version: 1, startedAt: Date.now(), inventoryStale: state.inventory.stale });

    Debug.info('Retro Smithmagic controller ready; writes remain guarded by active versioned mapping authorization.');
})();
