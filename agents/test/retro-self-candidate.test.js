'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { worldSelfCandidate } = require('../core/world-self-candidate');

function retroWorldState(overrides = {}) {
    const startedAt = Date.now() - 1000;
    const state = {
        connection: { connected: true, realm: 'world', sessionStartedAt: startedAt },
        currentMapId: 7760,
        currentMapIdObservedAt: startedAt + 100,
        map: { mapId: 7760, observedAt: startedAt + 100, stale: false, snapshot: { actors: [] } },
        character: {
            candidate: {
                actorId: 2024730, nameCandidates: [], cellId: 304, observedAt: startedAt + 200,
                source: 'retro_client_movement_response', connectionMatched: true, confirmed: false, stale: false
            }
        },
        retro: {
            connectionActorId: 2024730,
            mapDataAt: startedAt + 100,
            mapLoadedAt: startedAt + 150,
            position: {
                mapId: 7760, cellId: 317, actorId: 2024730,
                observedAt: startedAt + 250, source: 'retro_client_movement_ack', stale: false
            }
        }
    };
    return { ...state, ...overrides };
}

test('Retro Self candidate uses the fresh process-correlated connection actor', () => {
    const state = retroWorldState();
    assert.deepEqual(worldSelfCandidate(state, null), {
        actorId: 2024730,
        nameCandidates: [],
        cellId: 317,
        direction: null,
        observedAt: state.retro.position.observedAt,
        match: 'unique_retro_client_connection_actor',
        stale: false,
        confidence: 'candidate_until_character_name_or_selection_is_confirmed'
    });
});

test('Retro Self candidate is withheld for mismatched actors, stale positions, or another map', () => {
    const mismatchedActor = retroWorldState();
    mismatchedActor.retro.connectionActorId = 42;
    assert.equal(worldSelfCandidate(mismatchedActor, null), null);

    const stalePosition = retroWorldState();
    stalePosition.retro.position.stale = true;
    assert.equal(worldSelfCandidate(stalePosition, null), null);

    const wrongMap = retroWorldState();
    wrongMap.currentMapId = 7426;
    assert.equal(worldSelfCandidate(wrongMap, null), null);
});
