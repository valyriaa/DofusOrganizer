'use strict';

function createIl2cpp(process, guard, controller, gc) {
    const pending = new Set();

    function request(operation, options = {}) {
        try {
            guard();
            if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('IL2CPP options must be an object.');
            const allowed = ['assembly', 'namespace', 'name', 'filter', 'field', 'offset', 'limit'];
            for (const key of Object.keys(options)) {
                if (!allowed.includes(key)) throw new TypeError(`Unknown IL2CPP option: ${key}.`);
            }
            if (operation !== 'staticField' && options.field !== undefined) throw new TypeError('IL2CPP field is only supported for staticField.');
            if (operation === 'staticField' && (typeof options.field !== 'string' || !options.field || options.field.length > 512 || options.field.includes('\0') || options.filter !== undefined)) throw new TypeError('IL2CPP staticField requires an exact field name of at most 512 characters without NUL.');
            const query = { operation, offset: options.offset ?? 0, limit: options.limit ?? 100 };
            for (const key of ['assembly', 'namespace', 'name', 'filter']) {
                const value = options[key];
                if (value == null) continue;
                if (typeof value !== 'string' || value.length > 512 || value.includes('\0')) throw new TypeError(`IL2CPP ${key} must be a string of at most 512 characters without NUL.`);
                query[key] = value;
            }
            if (operation === 'staticField') query.filter = options.field;
            if (!Number.isInteger(query.offset) || query.offset < 0 || query.offset > 0xffffffff) throw new RangeError('IL2CPP offset must be an unsigned 32-bit integer.');
            if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 500) throw new RangeError('IL2CPP limit must be between 1 and 500.');
            if (['class', 'fields', 'methods', 'properties', 'relationships', 'enumValues', 'staticField'].includes(operation) && (!query.assembly || !query.name)) throw new TypeError('IL2CPP assembly and class name are required.');
            if (typeof process.il2cppQuery !== 'function') {
                const error = new Error('IL2CPP bridge is unavailable for this process.');
                error.code = 'IL2CPP_BRIDGE_UNAVAILABLE';
                throw error;
            }
            controller.queue++;
            return new Promise((resolve, reject) => {
                let settled = false;
                const aborter = new AbortController();
                const finish = (error, value) => {
                    if (settled) return;
                    if (!controller.alive && !error) {
                        error = new Error('Script stopped while an IL2CPP request was pending.');
                        error.code = 'IL2CPP_REQUEST_CANCELLED';
                    }
                    settled = true;
                    pending.delete(cancel);
                    controller.queue--;
                    gc();
                    if (error) reject(error); else resolve(value);
                };
                const cancel = () => {
                    aborter.abort();
                    const error = new Error('Script stopped while an IL2CPP request was pending.');
                    error.code = 'IL2CPP_REQUEST_CANCELLED';
                    finish(error);
                };
                pending.add(cancel);
                Promise.resolve().then(() => {
                    if (!controller.alive) throw new Error('Script stopped.');
                    return process.il2cppQuery(query, aborter.signal);
                }).then(value => finish(null, value), error => finish(error));
            });
        } catch (error) {
            return Promise.reject(error);
        }
    }

    return {
        api: Object.freeze({
            status: () => request('status'),
            unityVersion: () => request('unityVersion'),
            assemblies: options => request('assemblies', options),
            classes: options => request('classes', options),
            class: options => request('class', options),
            fields: options => request('fields', options),
            methods: options => request('methods', options),
            properties: options => request('properties', options),
            relationships: options => request('relationships', options),
            enumValues: options => request('enumValues', options),
            staticField: options => request('staticField', options),
        }),
        dispose: () => { for (const cancel of [...pending]) cancel(); },
    };
}

module.exports = createIl2cpp;