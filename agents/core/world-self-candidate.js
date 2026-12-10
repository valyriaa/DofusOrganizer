'use strict';

function accountKey(value) {
    if (Number.isSafeInteger(value)) {
        const high = Math.floor(value / 4294967296), low = value - high * 4294967296;
        return `${high >>> 0}:${low >>> 0}`;
    }
    if (typeof value === 'string' && /^-?\d+$/.test(value)) return accountKey(Number(value));
    if (value && Number.isInteger(value.low) && Number.isInteger(value.high)) return `${value.high >>> 0}:${value.low >>> 0}`;
    return null;
}

function actorAccountKeys(value, depth = 0, out = []) {
    if (!value || typeof value !== 'object' || depth > 10 || out.length > 8) return out;
    for (const [key, child] of Object.entries(value)) {
        if (/^account_?id$/i.test(key)) {
            const id = accountKey(child);
            if (id) out.push(id);
        } else if (child && typeof child === 'object') actorAccountKeys(child, depth + 1, out);
    }
    return out;
}

function actorNames(actor) {
    const named = actor?.actor_information?.role_play_actor?.named_actor;
    if (!named || typeof named !== 'object') return [];
    const names = [];
    function visit(value, depth = 0) {
        if (depth > 6 || names.length >= 3 || !value || typeof value !== 'object') return;
        for (const [key, child] of Object.entries(value)) {
            if (typeof child === 'string' && child && /^(name|character_?name)$/i.test(key) && !names.includes(child)) names.push(child);
            else if (child && typeof child === 'object') visit(child, depth + 1);
        }
    }
    visit(named);
    return names;
}

function retroSelfCandidate(state) {
    if (state?.map?.stale) return null;
    const candidate = state?.character?.candidate;
    const position = state?.retro?.position;
    const actorKey = accountKey(candidate?.actorId);
    const connectionKey = accountKey(state?.retro?.connectionActorId);
    const currentMapId = state?.currentMapId ?? state?.map?.mapId;
    const sessionStartedAt = state?.connection?.sessionStartedAt || 0;
    const mapIsFresh = Number.isFinite(state?.currentMapIdObservedAt) &&
        state.currentMapIdObservedAt >= sessionStartedAt && state.map?.mapId === currentMapId &&
        Number.isFinite(state?.retro?.mapDataAt) && state.retro.mapDataAt >= sessionStartedAt &&
        Number.isFinite(state?.retro?.mapLoadedAt) && state.retro.mapLoadedAt >= state.retro.mapDataAt;
    if (!mapIsFresh || candidate?.connectionMatched !== true || candidate.stale || !actorKey ||
        actorKey !== connectionKey || accountKey(position?.actorId) !== actorKey || position?.mapId !== currentMapId ||
        position.stale === true || !Number.isInteger(position.cellId) ||
        !Number.isFinite(position.observedAt) || position.observedAt < sessionStartedAt ||
        !Number.isFinite(candidate.observedAt) || candidate.observedAt < sessionStartedAt) return null;

    return {
        actorId: candidate.actorId,
        nameCandidates: Array.isArray(candidate.nameCandidates) ? candidate.nameCandidates : [],
        cellId: position.cellId,
        direction: position.direction ?? candidate.direction ?? null,
        observedAt: position.observedAt,
        match: 'unique_retro_client_connection_actor',
        stale: false,
        confidence: 'candidate_until_character_name_or_selection_is_confirmed'
    };
}

function worldSelfCandidate(state, processAccountId) {
    if (state?.map?.stale) return null;
    const retroCandidate = retroSelfCandidate(state);
    if (retroCandidate) return retroCandidate;

    const target = accountKey(processAccountId);
    const actors = state?.map?.snapshot?.actors;
    if (!target || !Array.isArray(actors)) return null;
    const matches = actors.filter(actor => actorAccountKeys(actor?.actor_information).includes(target));
    if (matches.length !== 1) return null;
    const actor = matches[0], key = accountKey(actor.actor_id);
    const latest = key ? state.actorPositions?.[key] : null;
    return {
        actorId: actor.actor_id,
        nameCandidates: actorNames(actor),
        cellId: latest?.cellId ?? actor.disposition?.cell_id ?? null,
        direction: latest?.direction ?? actor.disposition?.direction ?? null,
        observedAt: latest?.observedAt ?? state.map.observedAt,
        match: 'unique_actor_account_id_matches_current_process_account',
        stale: false,
        confidence: 'candidate_until_character_name_or_selection_is_confirmed'
    };
}

module.exports = { accountKey, worldSelfCandidate };
