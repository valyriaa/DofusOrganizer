'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function confirmedMappingFixture() {
    const protocolStatus = { status: 'verified', verified: true, runtimeVersion: 'test-runtime', mappingVersion: 'test-runtime' };
    const roles = {
        selection: 'character_selection_event', map: 'map_snapshot', character_stats: 'character_stats_event',
        'type.ankama.com/kta': 'character_selection_request', 'type.ankama.com/jnj': 'map_snapshot',
        'type.ankama.com/krg': 'character_stats_event'
    };
    const directions = {
        character_selection_request: 'client_to_server', character_selection_event: 'server_to_client',
        map_snapshot: 'server_to_client', character_stats_event: 'server_to_client'
    };
    const confirmedPacketTypes = Object.fromEntries(Object.entries(roles).map(([type, role]) => [type, {
        protocolVersion: protocolStatus.runtimeVersion, typeUrl: type, role, direction: directions[role]
    }]));
    return {
        protocolStatus, confirmedPacketTypes,
        isPacketTypeConfirmed(type, direction) { return confirmedPacketTypes[type]?.direction === direction; }
    };
}

test('Unity observer initializes selected identity, map position, and characteristics from server events', () => {
    const observers = [];
    const cache = {};
    const mappings = confirmedMappingFixture();
    const context = {
        Buffer,
        ArrayBuffer,
        Cache: {
            get(key, fallback) { return cache[key] ?? fallback; },
            set(key, value) { cache[key] = value; }
        },
        Net: {
            getStore: () => ({ type: 'world' }),
            mappings: () => mappings,
            client: { mappingStatus: mappings.protocolStatus },
            any: callback => observers.push(callback)
        },
        Agent: { onRequest() {} },
        Environment: { GAME_ID: 1, ACCOUNT_ID: 12345, pid: 81 },
        Debug: { info() {}, warn() {} },
        setInterval: () => 1,
        clearInterval() {}
    };
    const source = fs.readFileSync(path.join(__dirname, '../skills/organizer-dofus/scripts/early-state-observer.js'), 'utf8');
    vm.runInNewContext(source, context, { filename: 'early-state-observer.js' });
    const observe = observers[0];

    const actorId = { low: 911, high: 0, unsigned: false };
    observe({
        type: 'selection', mappedType: 'CharacterSelectionEvent', from: 'target',
        asMappedObject: () => ({ success: { character: {
            id: actorId, character_basic_information: { name: 'xwell-artuur', level: 34 }
        } } })
    });
    observe({
        type: 'map', mappedType: 'MapComplementaryInformationEvent', from: 'target',
        asMappedObject: () => ({ map_id: 701, subarea_id: 9, actors: [
            { actor_id: actorId, disposition: { cell_id: 407, direction: 1 }, actor_information: {
                role_play_actor: { named_actor: { name: 'xwell-artuur', account_id: 12345 } }
            } }
        ], interactive_elements: [], stated_elements: [] })
    });
    observe({
        type: 'character_stats', mappedType: 'CharacterCharacteristicsEvent', from: 'target',
        asMappedObject: () => ({ stats: {
            experience: { low: 970096, high: 0, unsigned: false },
            life: { life: 220, max: 220 },
            characteristics: [{ characteristic_id: 9, base: 6, additional: 0 }]
        } })
    });

    const state = cache.world_state;
    assert.equal(state.character.identity.id.low, 42);
    assert.equal(state.character.identity.character_basic_information.name, 'xwell-artuur');
    assert.equal(state.character.identity.character_basic_information.level, 34);
    assert.equal(state.character.position.mapId, 701);
    assert.equal(state.character.position.cellId, 407);
    assert.equal(state.character.position.direction, 1);
    assert.equal(state.character.stats.experience.low, 970096);
    assert.equal(state.character.stats.life.max, 220);
    assert.equal(state.character.statsSource, 'unity_mapped_characteristics');
    assert.equal(state.character.statsActorId.low, 42);
    assert.ok(state.character.statsObservedAt >= state.map.observedAt);
});

test('Unity observer buffers early characteristics until the current account actor appears', () => {
    const observers = [];
    const cache = {};
    const mappings = confirmedMappingFixture();
    let handleRequest;
    const context = {
        Buffer,
        ArrayBuffer,
        Cache: {
            get(key, fallback) { return cache[key] ?? fallback; },
            set(key, value) { cache[key] = value; }
        },
        Net: {
            getStore: () => ({ type: 'world' }),
            mappings: () => mappings,
            client: { mappingStatus: mappings.protocolStatus },
            any: callback => observers.push(callback)
        },
        Agent: { onRequest: callback => { handleRequest = callback; } },
        Environment: { GAME_ID: 1, ACCOUNT_ID: 12345, pid: 82 },
        Debug: { info() {}, warn() {} },
        setInterval: () => 1,
        clearInterval() {}
    };
    const source = fs.readFileSync(path.join(__dirname, '../skills/organizer-dofus/scripts/early-state-observer.js'), 'utf8');
    vm.runInNewContext(source, context, { filename: 'early-state-observer.js' });
    const observe = observers[0];

    observe({
        type: 'character_stats', mappedType: 'CharacterCharacteristicsEvent', from: 'target',
        asMappedObject: () => ({ stats: { kamas: { low: 321, high: 0, unsigned: false }, characteristics: [] } })
    });
    assert.equal(cache.world_state.character.stats, undefined);
    assert.ok(cache.world_state.character.pendingStats);

    observe({
        type: 'map', mappedType: 'MapComplementaryInformationEvent', from: 'target',
        asMappedObject: () => ({ map_id: 702, subarea_id: 9, actors: [
            { actor_id: 42, disposition: { cell_id: 20, direction: 6 }, actor_information: {
                role_play_actor: { named_actor: { name: 'xwell-artuur', account_id: 12345 } }
            } }
        ], interactive_elements: [], stated_elements: [] })
    });

    assert.equal(cache.world_state.character.identity, null);
    assert.equal(cache.world_state.character.stats.kamas.low, 321);
    assert.equal(cache.world_state.character.statsActorId, 42);
    assert.equal(cache.world_state.character.statsStale, false);

    const confirmation = handleRequest({
        operation: 'identify_self', actorId: 42, characterName: 'xwell-artuur', confirmed: true
    });
    assert.equal(confirmation.confirmed, true);
    assert.equal(cache.world_state.character.identity.name, 'xwell-artuur');
    assert.equal(cache.world_state.character.position.cellId, 20);
});

test('Unity observer initializes fresh Self ID from the confirmed character-selection request', () => {
    const observers = [];
    const cache = {};
    const mappings = confirmedMappingFixture();
    const context = {
        Buffer,
        ArrayBuffer,
        Cache: {
            get(key, fallback) { return cache[key] ?? fallback; },
            set(key, value) { cache[key] = value; }
        },
        Net: {
            getStore: () => ({ type: 'world' }),
            mappings: () => mappings,
            client: { mappingStatus: mappings.protocolStatus },
            any: callback => observers.push(callback)
        },
        Agent: { onRequest() {} },
        Environment: { GAME_ID: 1, ACCOUNT_ID: 12345, pid: 83 },
        Debug: { info() {}, warn() {} },
        setInterval: () => 1,
        clearInterval() {}
    };
    const source = fs.readFileSync(path.join(__dirname, '../skills/organizer-dofus/scripts/early-state-observer.js'), 'utf8');
    vm.runInNewContext(source, context, { filename: 'early-state-observer.js' });
    const observe = observers[0];
    const actorId = { low: 990, high: 0, unsigned: false };

    observe({
        type: 'type.ankama.com/kta', mappedType: 'CharacterSelectionRequest', from: 'client',
        asMappedObject: () => ({ character_id: actorId })
    });
    observe({
        type: 'type.ankama.com/jnj', mappedType: 'MapComplementaryInformationEvent', from: 'target',
        asMappedObject: () => ({ map_id: 703, subarea_id: 9, actors: [
            { actor_id: actorId, disposition: { cell_id: 31, direction: 2 }, actor_information: {
                role_play_actor: { named_actor: { name: 'fresh-candidate', account_id: 12345 } }
            } }
        ], interactive_elements: [], stated_elements: [] })
    });
    observe({
        type: 'type.ankama.com/krg', mappedType: 'CharacterCharacteristicsEvent', from: 'target',
        asMappedObject: () => ({ stats: { experience: { low: 456, high: 0, unsigned: false } } })
    });

    const state = cache.world_state;
    assert.equal(state.character.identity.id.low, 42);
    assert.equal(state.character.identityStale, false);
    assert.equal(state.character.identitySource, 'character_selection_request');
    assert.equal(state.character.position.mapId, 703);
    assert.equal(state.character.position.cellId, 31);
    assert.equal(state.character.position.stale, false);
    assert.equal(state.character.stats.experience.low, 456);
    assert.equal(state.character.statsActorId.low, 42);
    assert.equal(state.character.statsStale, false);
});

test('Unity observer refreshes stale cached location from confirmed roleless packet mappings', () => {
    const observers = [];
    const cache = {
        world_state: {
            connection: { sessionStartedAt: Date.now() - 5000 },
            character: {
                identity: { id: 42, character_basic_information: { name: 'FreshMapTest' } },
                idKey: '0:42', identityStale: false,
                position: { mapId: 701, cellId: 1, stale: false }
            },
            map: { mapId: 701, snapshot: { actors: [] }, stale: false },
            currentMapId: 701, actorPositions: {}
        }
    };
    const protocolStatus = { status: 'verified', verified: true, runtimeVersion: 'roleless-test', mappingVersion: 'roleless-test' };
    const mappings = {
        protocolStatus, confirmedPacketTypes: {},
        isPacketTypeConfirmed(type, direction) { return type.startsWith('type.ankama.com/') && direction === 'server_to_client'; }
    };
    const context = {
        Buffer,
        ArrayBuffer,
        Cache: {
            get(key, fallback) { return cache[key] ?? fallback; },
            set(key, value) { cache[key] = value; }
        },
        Net: {
            getStore: () => ({ type: 'world' }),
            mappings: () => mappings,
            client: { mappingStatus: protocolStatus },
            any: callback => observers.push(callback)
        },
        Agent: { onRequest() {} },
        Environment: { GAME_ID: 1, ACCOUNT_ID: 12345, pid: 84 },
        Debug: { info() {}, warn() {} },
        setInterval: () => 1,
        clearInterval() {}
    };
    const source = fs.readFileSync(path.join(__dirname, '../skills/organizer-dofus/scripts/early-state-observer.js'), 'utf8');
    vm.runInNewContext(source, context, { filename: 'early-state-observer.js' });
    const observe = observers[0];
    const actorId = { low: 429, high: 0, unsigned: false };

    observe({
        type: 'type.ankama.com/a1', from: 'target',
        asMappedObject: () => ({ success: { character: {
            id: actorId, character_basic_information: { name: 'FreshMapTest', level: 34 }
        } } })
    });
    observe({
        type: 'type.ankama.com/a2', from: 'target',
        asMappedObject: () => ({ map_id: 702, subarea_id: 9, actors: [
            { actor_id: actorId, disposition: { cell_id: 377, direction: 1 }, actor_information: {
                role_play_actor: { named_actor: { name: 'FreshMapTest', account_id: 12345 } }
            } }
        ], interactive_elements: [], stated_elements: [] })
    });

    const state = cache.world_state;
    assert.equal(state.map.stale, false);
    assert.equal(state.currentMapId, 702);
    assert.equal(state.character.identityStale, false);
    assert.equal(state.character.position.mapId, 702);
    assert.equal(state.character.position.cellId, 377);
    assert.equal(state.character.position.stale, false);
});
