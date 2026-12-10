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

    function actionOptions(name, options) {
        if (!options || typeof options !== 'object' || Array.isArray(options)) {
            throw new Error(`${name} options must be an object.`);
        }
        return options;
    }

    function runPrepForItem(options = {}) {
        return request('run_prep_for_item', actionOptions('runPrepForItem', options));
    }

    function runStrategyForItem(options = {}) {
        return request('run_strategy_for_item', actionOptions('runStrategyForItem', options));
    }

    function runTrainingForItems(options = {}) {
        return request('run_training_for_items', actionOptions('runTrainingForItems', options));
    }

    function getStats(options = {}) {
        return request('get_stats', actionOptions('getStats', options));
    }

    return Object.freeze({
        game: 'dofus-retro',
        runPrepForItem,
        runStrategyForItem,
        runTrainingForItems,
        getStats
    });
}

module.exports = { createFmApi };
