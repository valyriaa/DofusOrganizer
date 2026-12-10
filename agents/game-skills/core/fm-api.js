'use strict';

const { scriptIdFor: fmControllerScriptId } = require('./fm-controller');

function createFmApi({ vm, gameId, realm, pid, getState, requestController } = {}) {
    const scriptId = fmControllerScriptId(gameId, realm, pid);

    async function request(operation, options = {}) {
        if (gameId !== 101 || realm !== 'world') throw new Error('FM API is available only in a Retro world VM.');
        if (typeof requestController !== 'function') throw new Error('FM controller request channel is unavailable.');
        const state = getState?.();
        if (state?.connection?.connected !== true || state.connection.realm !== 'world') {
            throw new Error('FM API requires a connected Retro world VM.');
        }
        if (!Array.isArray(vm?.instances) || !vm.instances.includes(scriptId)) {
            throw new Error('Persistent FM controller is not running in this VM. Rebuild/restart Organizer to load the built-in FM API.');
        }
        if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Error('FM options must be an object.');
        return requestController({ ...options, operation });
    }

    function buyRunes(type, quantity, options = {}) {
        if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Error('BuyRunes options must be an object.');
        return request('buy_runes', { ...options, type, quantity });
    }

    return Object.freeze({
        game: 'dofus-retro',
        status: () => request('status'),
        queryItems: options => request('query_items', options),
        plan: () => request('plan'),
        setTarget: options => request('set_target', options),
        openBelt: options => request('open_belt', options),
        putItem: options => request('put_item', options),
        putRune: options => request('put_rune', options),
        removeItem: options => request('remove_item', options),
        fuseOnce: options => request('fuse_once', options),
        optimizeTo90: options => request('optimize_to_90', options),
        optimizeToMax: options => request('optimize_to_max', options),
        startStrategy: options => request('start_strategy', options),
        strategyResult: () => request('strategy_result'),
        beginExploreBudget: options => request('begin_explore_budget', options),
        endExploreBudget: options => request('end_explore_budget', options),
        BuyRunes: buyRunes,
        buyRunes,
        close: options => request('close', options)
    });
}

module.exports = { createFmApi };
