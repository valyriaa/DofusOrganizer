const vm = require("vm");
const http = require("http");
const https = require("https");
const { URL } = require("url");
const EventEmitter = require("events");
const path = require('node:path');
const os = require('os');
const fs = require('fs');
const Queue = require('./sourcer');
const GamePacket = require("./net/packet");
const createIl2cpp = require('./il2cpp');
const { scriptIdFor: stateObserverScriptId, startEarlyStateObserver } = require('../agents/core/early-state-observer');
const { scriptIdFor: navigationScriptId, startNavigationController } = require('../agents/core/navigation-controller');
const { scriptIdFor: fmControllerScriptId, startFmController } = require('../agents/core/fm-controller');
const { createFmApi } = require('../agents/core/fm-api');
const { createMapApi } = require('../agents/core/map-api');

const INSTANCE_ID = process.env.IID || "default";
const STARTUP_PACKET_HISTORY_MS = 30000;
const MAX_STARTUP_PACKET_HISTORY_PACKETS = 128;
const MAX_STARTUP_PACKET_HISTORY_BYTES = 2 * 1024 * 1024;

const DEFAULT_PATH = path.join(os.homedir(), ".dofus-organizer", INSTANCE_ID);
const DEFAULT_VM_LOGS_PATH = path.join(DEFAULT_PATH, "logs");

if (!fs.existsSync(DEFAULT_VM_LOGS_PATH)) {
    fs.mkdirSync(DEFAULT_VM_LOGS_PATH, { recursive: true })
}

const onExit = (function exit() {
    var isSignaled = false, isExiting;

    var SHUTDOWN_SIGNALS = ['SIGINT', 'SIGTERM'];
    var shutdownListeners = [];

    process.stdin.resume();

    const processOnce = (signals, fn) => {
        return signals.forEach(sig => {
            process.on(sig, fn.bind(null, sig));
        });
    };

    async function shutdownHandler(error) {
        if (!isSignaled) {
            console.log('unhandled error occured: ', error);
            const promises = [...shutdownListeners].map((f, i) => f(error));
            Promise.allSettled(promises);
            isSignaled = true;
            return;
        }
    }

    processOnce(SHUTDOWN_SIGNALS, shutdownHandler);

    function addListener(listener, clearAll) {
        clearAll && (shutdownListeners = [])
        shutdownListeners.push(listener);
        return listener;
    };

    Object.defineProperty(addListener, 'isSignaled', {
        get: function () {
            return isSignaled;
        }
    });

    addListener.shutdownHandler = shutdownHandler;
    addListener.clear = function () {
        shutdownListeners = [];
    };

    process.once('uncaughtException', shutdownHandler);
    process.once('unhandledRejection', shutdownHandler);

    const { app } = require('electron') || {}

    if (app) {
        app.on('before-quit', shutdownHandler);
        app.on('will-quit', shutdownHandler);
        app.on('quit', shutdownHandler);
    }

    if (typeof process.env.STOP_TIME_MIN == 'number') {
        setTimeout(shutdownHandler, process.env.STOP_TIME_MIN * 60 * 1000)
    }

    return addListener;
})()

function getPropertyTypeValue(key, val, type) {
    if (val == undefined || val == null) {
        return val;
    }
    else if (type == "object") {
        try {
            return JSON.parse(Buffer.from(val, "hex").toString("utf-8"));
        }
        catch { return null; }
    }
    else if (/^\d+$/.test(val) && !isNaN(parseInt(val))) {
        return parseInt(val);
    }
    else if (val == "true" || val == "false") {
        return val == "true";
    }
    else if (val == "undefined" || val == "null") {
        return null;
    }
    return val;
}

function getSaveValue(key, val, type) {
    if (type == "object") {
        try {
            return Buffer.from(JSON.stringify(val), "utf-8").toString("hex");
        }
        catch { return ""; }
    }
    return getPropertyTypeValue(key, val, type);
}

function readProperties(filePath) {
    const content = fs.readFileSync(filePath, 'utf-8');
    const lines = content.split('\n');
    const properties = {};

    for (let line of lines) {
        line = line.trim();
        if (!line || line.startsWith('#') || line.startsWith('!')) continue;

        const delimiterIndex = line.indexOf('=');
        if (delimiterIndex === -1) continue;

        const key = line.substring(0, delimiterIndex).trim();
        const value = line.substring(delimiterIndex + 1).trim();

        properties[key] = getPropertyTypeValue(key, value, "object");
    }

    return properties;
}

var initInstance;

function StoreFile() {
    if (!initInstance) {
        let initFile = path.join(DEFAULT_PATH, "store.properties");
        let initContent, emitter = new EventEmitter();
        if (!fs.existsSync(initFile)) {
            if (!fs.existsSync(path.dirname(initFile))) {
                fs.mkdirSync(path.dirname(initFile));
            }
            initContent = {}
            fs.writeFileSync(initFile, Object.entries(initContent).map((entry) => `${entry[0]} = ${getSaveValue(...entry, typeof entry[1])}`).join('\n'));
        }
        else {
            initContent = readProperties(initFile);
        }

        this.get = function (key) {
            return initContent[key];
        }

        this.set = function (key, value) {
            initContent[key] = value;
            emitter.emit('update', key, value);
        }

        this.json = function () {
            return !initContent ? null : JSON.stringify(initContent);
        }

        let saveQueue = Promise.resolve();
        this.save = function () {
            const content = Object.entries(initContent).map((entry) => `${entry[0]} = ${getSaveValue(...entry, typeof entry[1])}`).join('\n');
            saveQueue = saveQueue.catch(() => { }).then(() => fs.promises.writeFile(initFile, content));
            return saveQueue;
        }

        this.events = emitter;

        onExit(this.save.bind(this));

        initInstance = Object.freeze(this);

        console.info(`init file loaded.`);
    }

    return initInstance;
}

Object.defineProperty(StoreFile, "instance", {
    get: () => new StoreFile()
});

Object.defineProperty(StoreFile, "base_dir", {
    get: () => DEFAULT_PATH
})

const PERSISTENT_CACHE_STORE_KEY = 'persistent_cache_v1';
const persistentCacheValues = (() => {
    const saved = StoreFile.instance.get(PERSISTENT_CACHE_STORE_KEY);
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
})();

function persistentCacheInstance() {
    return {
        get(key, defaultValue = null) {
            if (typeof key !== 'string') return defaultValue;
            if (!Object.prototype.hasOwnProperty.call(persistentCacheValues, key)) return defaultValue;
            return JSON.parse(JSON.stringify(persistentCacheValues[key]));
        },
        set(key, value) {
            if (typeof key !== 'string' || !key) throw new Error('PersistentCache key must be a non-empty string.');
            const serialized = JSON.stringify(value);
            if (serialized === undefined) throw new Error('PersistentCache values must be JSON-serializable.');
            persistentCacheValues[key] = JSON.parse(serialized);
            StoreFile.instance.set(PERSISTENT_CACHE_STORE_KEY, { ...persistentCacheValues });
        },
        delete(key) {
            if (typeof key !== 'string') return;
            delete persistentCacheValues[key];
            StoreFile.instance.set(PERSISTENT_CACHE_STORE_KEY, { ...persistentCacheValues });
        },
        keys() { return Object.keys(persistentCacheValues); }
    };
}

const debugInstance = (sourceId) => ({
    info: (a) => {
        ScriptVM.debug(sourceId, "Debug", "info", "info", a);
    },

    warn: (a) => {
        ScriptVM.debug(sourceId, "Debug", "warn", "warn", a);
    },

    error: (a) => {
        ScriptVM.debug(sourceId, "Debug", "error", "error", a);
    }
});
const processInstance = (process, sourceId, guard) => ({
    id: process.id,
    pid: process.pid,
    env: process.env,
    index: process.index,
    account: process.account,
    height: process.height,
    width: process.width,
    click: async (...args) => {
        await guard.async();
        ScriptVM.debug(sourceId, "Process", "click", "info", `clicking ...`);
        return process.click(...args);
    },
    ClickRawWindowAt: async (...args) => {
        await guard.async();
        ScriptVM.debug(sourceId, "Process", "click", "info", `clicking raw...`);
        return process.ClickRawWindowAt(...args);
    },
    type: async (...args) => {
        await guard.async();
        ScriptVM.debug(sourceId, "Process", "type", "info", `typing ...`);
        return process.type(...args);
    },
    hide: async (...args) => {
        await guard.async();
        ScriptVM.debug(sourceId, "Process", "hide", "info", `hiding ...`);
        return process.hide(...args);
    },
    resize: async (...args) => {
        await guard.async();
        ScriptVM.debug(sourceId, "Process", "resize", "info", `resizing`);
        return process.resize(...args);
    },
    close: async (...args) => {
        await guard.async();
        ScriptVM.debug(sourceId, "Process", "close", "info", `closing ...`);
        return process.close(...args);
    },
});

const electronInstance = (process, sourceId, guard) => ({
    get available() {
        return !!process.electronChannel;
    },
    evaluate: async (predicate, ...args) => {
        await guard.async();
        const electron = process.electronChannel;
        if (!electron) {
            throw new Error('Electron CDP is not available for this process.');
        }
        ScriptVM.debug(sourceId, "Electron", "evaluate", "info", "evaluating in the Electron process...");
        return electron.evaluate(predicate, ...args);
    },
    send: async (method, params = {}) => {
        await guard.async();
        const electron = process.electronChannel;
        if (!electron) {
            throw new Error('Electron CDP is not available for this process.');
        }
        if (typeof method !== 'string' || !method) {
            throw new Error('CDP method must be a non-empty string.');
        }
        ScriptVM.debug(sourceId, "Electron", "send", "info", `sending CDP command '${method}' ...`);
        return electron.send(method, params);
    }
});

const cacheInstance = (cache, sourceId, guard, isTemp = false) => ({
    get: (k, def = null) => {
        let key = sourceId ? `${sourceId}:${k}` : k;
        return cache.has(key)
            ? cache.get(key)
            : def;
    },
    set: (k, v) => {
        cache.set(!sourceId ? k : `${sourceId}:${k}`, v);
    },
    keys: () => {
        return Array.from(cache.keys()).map(k => k.split(':').pop());
    },
    delete: (k) => {
        ScriptVM.debug(sourceId, "Cache", "delete", "info", `removing '${k}' from cache`);

        cache.delete(!sourceId ? k : `${sourceId}:${k}`);
    }
});

const netInstance = (client, handlers, sourceId, accountId, guard) => ({
    client,
    getStore: () => {
        if (!client.store) {
            return {};
        }
        return client.store;
    },
    register: (name, fn) => {
        guard();

        if (typeof fn !== "function") {
            throw new Error("invalid callback.")
        }

        ScriptVM.debug(sourceId, "Net", "register", "info", `handler for '${name}' registered.`);

        handlers.set(
            `${sourceId}:${name}`,
            fn
        );
    },
    any: (fn) => {

        if (typeof fn !== "function") {
            throw new Error("invalid callback.")
        }

        ScriptVM.debug(sourceId, "Net", "register", "info", `global handler registered.`);

        handlers.set(
            `${sourceId}:${accountId}:`,
            fn
        );
    },
    unregister: name => {
        ScriptVM.debug(sourceId, "Net", "unregister", "info", `handler for '${name}' removed.`);
        handlers.delete(`${sourceId}:${name}`);
    },
    send: async (type, data) => {

        // guard.async
        await guard.async();

        if (!client?.netClient || !client.netClient.connected) {
            return Promise.reject(new Error("client disconnected or destroyed."))
        }

        ScriptVM.debug(sourceId, "Net", "send", "info", `sending message '${type}' ...`);

        return client.send(type, data);
    },
    close: async () => {

        //guard.async
        await guard.async();

        if (!client?.netClient || !client.netClient.connected) {
            return Promise.reject(new Error("client disconnected or destroyed."))
        }

        ScriptVM.debug(sourceId, "Net", "close", "info", `closing net ...`);

        return client.netClient.close();
    },
    sendPacket: async (packet) => {

        //guard.async
        await guard.async();

        if (!client?.netClient || !client.netClient.connected) {
            return Promise.reject(new Error("client disconnected or destroyed."))
        }

        ScriptVM.debug(sourceId, "Net", "sendPacket", "info", `sending packet '${packet?.type}' ...`);

        return client.sendPacket(packet);
    },
    unwrap: (type, data) => {
        ScriptVM.debug(sourceId, "Net", "unwrap", "info", `unwrapping message '${type}' ...`);

        return client.unwrap(type, data);
    },
    mappings: () => {
        return client.mappings;
    },
    sendPayload: async (payload, responseType, timeout) => {

        //guard.async
        await guard.async();

        if (!client?.netClient || !client.netClient.connected) {
            return Promise.reject(new Error("client disconnected or destroyed."))
        }

        // ScriptVM.debug(sourceId, "Net", "sendPayload", "info", `sendPayload...`);
        return client.sendPayload(payload, responseType, timeout);
    },
    sendRaw: async (data) => {
        await guard.async();

        if (!client?.netClient || !client.netClient.connected) {
            return Promise.reject(new Error("client disconnected or destroyed."))
        }

        ScriptVM.debug(sourceId, "Net", "sendRaw", "info", `sendRaw...`);

        return client.sendRaw(Buffer.from(data, 'utf8'));
    }
});

const httpInstance = (sourceId, guard, controller) => {

    const requests = new Set();
    const request = async (method, url, body = null, headers = {}) => {
        await guard.async();

        controller.queue++;

        return new Promise((resolve) => {

            const aborter = new AbortController();
            const signal = aborter.signal;

            let done = false;

            const finish = (error, res) => {
                if (done) return;
                done = true;

                controller.queue--;
                requests.delete(entry);

                if (error) resolve({ error: error.message });
                else resolve(res);
            };

            const entry = {
                aborter,
                promise: null
            };

            try {
                const u = new URL(url);

                const lib = u.protocol === "https:" ? https : http;

                const opts = {
                    method,
                    hostname: u.hostname,
                    port: u.port || (u.protocol === "https:" ? 443 : 80),
                    path: u.pathname + u.search,
                    headers,
                    signal,
                    timeout: 5 * 60 * 1000
                };

                const req = lib.request(opts, res => {

                    let data = "";

                    res.on("data", c => data += c);

                    res.on("end", () => {
                        finish(null, {
                            status: res.statusCode,
                            headers: res.headers,
                            body: data
                        });
                    });
                });

                req.on("error", err => {
                    if (err.code === "ENOTFOUND") {
                        return finish(
                            new Error(`DNS lookup failed: ${u.hostname}`)
                        );
                    }

                    if (err.code === "ECONNREFUSED") {
                        return finish(
                            new Error(`Connection refused: ${u.hostname}`)
                        );
                    }

                    if (err.code === "ETIMEDOUT") {
                        return finish(
                            new Error(`Connection timeout: ${u.hostname}`)
                        );
                    }

                    finish(err);
                });

                req.on("timeout", () => {
                    req.destroy();
                    finish(new Error("Request timeout"));
                });

                if (body) {
                    if (typeof body === "object") {
                        body = JSON.stringify(body);
                    }

                    req.write(body);
                }

                req.end();

                entry.promise = new Promise((_, r) => {
                    signal.addEventListener("abort", () => {
                        req.destroy();
                        finish(new Error("Request aborted"));
                        r();
                    });
                });

                requests.add(entry);

            } catch (error) {
                finish(error);
            }
        });
    };

    const abortAll = async () => {

        const list = Array.from(requests);

        if (!list.length) return;

        for (const r of list) {
            try {
                r.aborter.abort();
            } catch { }
        }

        await Promise.allSettled(
            list.map(r => r.promise)
        );

        requests.clear();
    };

    controller.onStop = abortAll;

    return {

        get: (url, headers = {}) => {
            ScriptVM.debug(sourceId, "Http", "get", "info", `GET ${url}`);
            return request("GET", url, null, headers);
        },

        post: (url, body, headers = {}) => {
            ScriptVM.debug(sourceId, "Http", "post", "info", `POST ${url}`);

            if (!headers["Content-Type"]) {
                headers["Content-Type"] = "application/json";
            }

            return request("POST", url, body, headers);
        }
    };
};


class ExecutionScript extends EventEmitter {

    #vm;
    #id;
    #source;
    #script;
    #context;
    #running = false;
    #stopping = false;
    #controller;
    #logStream;
    #logFilePath;
    #directives = new Set();

    constructor(vmInstance, id, source, contextFactory) {
        super();

        this.#vm = vmInstance;
        this.#id = id;
        this.#source = source;

        this.#controller = {
            alive: true,
            onStop: null
        };

        let queue = 0;
        Object.defineProperty(this.#controller, "queue", {
            get: () => queue,
            set: (val) => {
                queue = val;
                // DEBUG: console.log(`[GC][${this.#id}] ${queue} reference(s)`)
            }
        });

        this.#parseDirectives();
        this.#initLogInstance();

        this.#context = contextFactory(id, this.#controller, this.#directives.has("concurrent_cache"));
        this.#script = new vm.Script(source, {
            filename: `script-${id}.js`
        });
    }

    get id() {
        return this.#id;
    }

    get context() {
        return this.#context;
    }

    get vm() {
        return this.#vm;
    }

    get running() {
        return this.#running && this.isReferenced;
    }

    get isReferenced() {
        return this.#controller.queue > 0 ||
            this.#vm.handlesExists(this.#id)
    }

    get logFile() {
        return this.#logFilePath;
    }

    get cacheKey() {
        return this.#vm.cacheKey(this.#id);
    }

    start() {
        if (this.#running) return 1;

        this.#running = true;

        try {
            this.log("vm", "start", "info", "running...");

            this.emit("started");

            this.#script.runInContext(this.#context);

            if (this.isReferenced) {
                return 1;
            }

        } catch (e) {
            this.log("vm", "start", "error", e.message);
        }

        this.stop("completed");

        return 0;
    }

    async stop(reason) {

        if (this.#stopping) return;
        else if (!this.#running) {
            this.emit("stopped");
            return;
        }

        this.log("vm", "stop", "info", reason || "stopping...");

        this.#stopping = true;
        this.#running = false;

        this.#controller.alive = false;

        if (this.#controller.onStop) {
            try {
                await this.#controller.onStop();
            } catch { }
        }

        if (this.#context) {
            await this.#context.dispose();
            this.#context.clearAllTimers();
            this.#context = null;
        }

        if (this.#script) {
            this.#script = null;
        }

        this.log("vm", "stop", "info", "stopped.");

        await this.#destroy();
    }

    log(api, action, type, message) {
        this.emit("output", api, action, type, message);
        if (this.#logStream.writable) {
            this.#logStream.write(`[${new Date().toISOString()}][${type}] ${api}.${action} ${message}\n`);
        }
        ScriptVM.gc(this.cacheKey);
    }

    #parseDirectives() {
        const regex = /"use\s+[^"]+"/gi;
        let match = null;
        while ((match = regex.exec(this.#source))) {
            this.#directives.add(match[0].toLowerCase().replace("use ", ""));
        }
    }

    #initLogInstance() {
        let logDir = path.join(DEFAULT_VM_LOGS_PATH, this.#id);
        if (!fs.existsSync(logDir)) {
            fs.mkdirSync(logDir);
        }
        this.#logFilePath = path.join(logDir, `log_${Date.now()}.txt`);
        this.#logStream = fs.createWriteStream(this.#logFilePath);
        this.#logStream.write(`Execution for ==========> ${this.cacheKey}`)
    }

    #destroy() {
        return new Promise((resolve, reject) => {
            const cleanup = () => {
                stream.off("error", onError);
                stream.off("finish", onFinish);
            };

            const onFinish = () => {
                cleanup();
                this.emit("stopped");
                this.removeAllListeners();
                this.#stopping = false;
                resolve();
            };

            const onError = (err) => {
                cleanup();
                this.#stopping = false;
                reject(err);
            };

            const stream = this.#logStream;

            if (!stream || stream.destroyed) {
                this.#stopping = false;
                return resolve();
            }

            stream.once("finish", onFinish);
            stream.once("error", onError);
            stream.end();
        });
    }
}


function randomString(len = 16) {
    return Math.random().toString(36).slice(2, 2 + len);
}

class ScriptVM extends EventEmitter {

    #hash;
    #globals;
    #handlers = new Map();
    #agentHandlers = new Map();
    #tmp = new Map();
    #cache = new Map();

    #process;
    #client;
    #stateObserverStarted = false;
    #stateObserverFailed = false;
    #navigationStarted = false;
    #navigationFailed = false;
    #navigationStartTimer = null;
    #fmStarted = false;
    #fmFailed = false;
    #fmStartTimer = null;
    #packetHistory = [];
    #packetHistoryBytes = 0;
    #packetHistoryDropped = 0;
    #packetHistoryStartedAt = null;

    running = false;

    #scripts = new Map();

    static #instances = new Map();
    static #StaticCache = new Map();

    static clearCache(sourceId) {
        let vmCache = StoreFile.instance.get("vm");
        if (!vmCache) {
            return;
        }
        vmCache = vmCache.filter(ch => !ch[0]?.startsWith(`${sourceId}:`));
        StoreFile.instance.set("vm", vmCache);
        return StoreFile.instance.save();
    }

    static debug(sourceId, api, action, type, message) {
        let script = ScriptVM.#instances.get(sourceId);
        if (!script) return;
        return script.log(api, action, type, message);
    }

    static #gc(sourceId) {
        let script = ScriptVM.#instances.get(sourceId);
        if (!script || script.isReferenced) return;
        return script.stop();
    }

    static gc(sourceId) {
        return setImmediate(() => ScriptVM.#gc(sourceId));
    }

    constructor(globals = {}) {
        super();

        this.#globals = globals;
        this.#hash = randomString(6);
        this.#loadCache();
    }

    get instances() {
        const runnings = [];
        for (let scriptEntry of this.#scripts.entries()) {
            const [sourceId, script] = scriptEntry;
            if (script.running) {
                runnings.push(sourceId);
            }
        }
        return runnings;
    }

    get hash() {
        return this.#hash;
    }

    get isRunning() {
        return this.running;
    }

    get cache() {
        return this.#cache;
    }

    get initialized() {
        return this.#client && this.#process;
    }

    get client() {
        return this.#client;
    }

    get process() {
        return this.#process;
    }

    get pid() {
        return this.#client?.pid;
    }

    get type() {
        return this.#client?.type;
    }

    get accountId() {
        return this.#process?.env?.ACCOUNT_ID;
    }

    cacheKey(sourceId) {
        return `${sourceId}:${this.#process?.env?.ACCOUNT_ID || this.#process.pid}`;
    }

    getScriptCache(sourceId) {
        const prefix = `${this.cacheKey(sourceId)}:`;
        const result = Object.create(null);
        const cache = this.#scripts.has(sourceId) ? this.#cache : (StoreFile.instance.get('vm') || []);
        for (const [key, value] of cache) {
            if (key.startsWith(prefix)) result[key.slice(prefix.length)] = value;
        }
        return result;
    }

    readCache(sourceId, key) {
        if (!sourceId) throw new Error('sourceId required.');
        const values = this.getScriptCache(sourceId);
        if (key === undefined) return { values };
        if (typeof key !== 'string') throw new Error('Cache key must be a string.');
        const found = Object.prototype.hasOwnProperty.call(values, key);
        return { found, value: found ? values[key] : null };
    }

    getPacketHistory() {
        return this.#packetHistory.map(({ packet, observedAt }) => ({ packet, observedAt }));
    }

    get packetHistoryDropped() {
        return this.#packetHistoryDropped;
    }

    clearPacketHistory() {
        this.#packetHistory = [];
        this.#packetHistoryBytes = 0;
        this.#packetHistoryDropped = 0;
        this.#packetHistoryStartedAt = null;
    }

    #rememberStartupPacket(packet) {
        if (this.#process?.game_id !== 1 || this.#client?.type !== 'world' || !packet || typeof packet !== 'object') return;
        const observedAt = Date.now();
        if (this.#packetHistoryStartedAt === null) this.#packetHistoryStartedAt = observedAt;
        if (observedAt - this.#packetHistoryStartedAt > STARTUP_PACKET_HISTORY_MS ||
            this.#packetHistory.length >= MAX_STARTUP_PACKET_HISTORY_PACKETS) {
            this.#packetHistoryDropped++;
            return;
        }
        const raw = packet.raw;
        const bytes = Buffer.isBuffer(raw) || ArrayBuffer.isView(raw)
            ? raw.byteLength
            : typeof raw === 'string' ? Buffer.byteLength(raw, 'utf8') : 0;
        if (this.#packetHistoryBytes + bytes > MAX_STARTUP_PACKET_HISTORY_BYTES) {
            this.#packetHistoryDropped++;
            return;
        }
        this.#packetHistory.push({ packet, observedAt, bytes });
        this.#packetHistoryBytes += bytes;
    }

    async requestScript(sourceId, request, timeoutMs = 10000) {
        const script = this.#scripts.get(sourceId);
        const handler = this.#agentHandlers.get(sourceId);
        if (!script || !script.running) throw new Error(`Script '${sourceId}' is not running.`);
        if (!handler) throw new Error(`Script '${sourceId}' has not registered an Agent request handler.`);
        if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) throw new Error('Request timeout must be between 1 and 60000 ms.');
        let timer, onStopped;
        try {
            return await Promise.race([
                Promise.resolve().then(() => handler(request)),
                new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Script request timed out after ${timeoutMs} ms.`)), timeoutMs); }),
                new Promise((_, reject) => { script.once('stopped', onStopped = () => reject(new Error(`Script '${sourceId}' stopped while handling the request.`))); })
            ]);
        } finally { clearTimeout(timer); script.off('stopped', onStopped); }
    }

    #startStateObserver() {
        if (!this.initialized || this.#stateObserverStarted || this.#stateObserverFailed) return;
        try {
            const started = startEarlyStateObserver(this, this.#process.game_id, this.#client.type, {
                appDir: __dirname,
                resourcesPath: global.process?.resourcesPath
            });
            this.#stateObserverStarted = true;
            console.info(`[STATE] ${started.started ? 'started' : 'already running'} ${started.scriptId} for ${this.#client.type} VM ${this.#hash}`);
        } catch (error) {
            this.#stateObserverFailed = true;
            console.error(`[STATE] automatic observer failed for ${this.#client.type} VM ${this.#hash}:`, error.message);
        }
    }

    #startNavigationWhenReady() {
        if (!this.initialized || this.#navigationStarted || this.#navigationFailed) return;
        if (!this.#client?.isAlive) {
            if (!this.#navigationStartTimer) {
                this.#navigationStartTimer = setInterval(() => this.#startNavigationWhenReady(), 100);
                this.#navigationStartTimer.unref?.();
            }
            return;
        }
        if (this.#navigationStartTimer) clearInterval(this.#navigationStartTimer);
        this.#navigationStartTimer = null;
        try {
            const navigator = startNavigationController(this, this.#process.game_id, this.#client.type, {
                appDir: __dirname,
                resourcesPath: global.process?.resourcesPath
            });
            this.#navigationStarted = true;
            if (navigator.supported) console.info(`[NAV] ${navigator.started ? 'started' : 'already running'} ${navigator.scriptId} for ${this.#client.type} VM ${this.#hash}`);
        } catch (error) {
            this.#navigationFailed = true;
            console.error(`[NAV] automatic navigator failed for ${this.#client.type} VM ${this.#hash}:`, error.message);
        }
    }

    #startFmControllerWhenReady() {
        if (!this.initialized || this.#fmStarted || this.#fmFailed ||
            this.#process.game_id !== 101 || this.#client.type !== 'world') return;
        if (!this.#client?.isAlive) {
            if (!this.#fmStartTimer) {
                this.#fmStartTimer = setInterval(() => this.#startFmControllerWhenReady(), 100);
                this.#fmStartTimer.unref?.();
            }
            return;
        }
        if (this.#fmStartTimer) clearInterval(this.#fmStartTimer);
        this.#fmStartTimer = null;
        try {
            const stateId = stateObserverScriptId(this.#process.game_id, this.#client.type, this.#process.pid);
            const initialWorldState = this.getScriptCache(stateId).world_state || null;
            const started = startFmController(this, this.#process.game_id, this.#client.type, {
                appDir: __dirname,
                resourcesPath: global.process?.resourcesPath,
                initialWorldState
            });
            this.#fmStarted = true;
            console.info(`[FM] ${started.started ? 'started' : 'already running'} ${started.scriptId} for ${this.#client.type} VM ${this.#hash}`);
        } catch (error) {
            this.#fmFailed = true;
            console.error(`[FM] automatic controller failed for ${this.#client.type} VM ${this.#hash}:`, error.message);
        }
    }

    initialize(process, client) {
        if (this.initialized && this.isRunning) {
            throw new Error(`cannot reinitialize while scripts running.`);
        }
        this.#process = process;
        this.#client = client;
        this.#stateObserverStarted = false;
        this.#stateObserverFailed = false;
        this.clearPacketHistory();
        if (this.#navigationStartTimer) clearInterval(this.#navigationStartTimer);
        this.#navigationStartTimer = null;
        this.#navigationStarted = false;
        this.#navigationFailed = false;
        if (this.#fmStartTimer) clearInterval(this.#fmStartTimer);
        this.#fmStartTimer = null;
        this.#fmStarted = false;
        this.#fmFailed = false;

        var p, d, c;

        this.__ubsub = () => {
            this.#client.off('packet', p);
            this.#client.off('disconnected', d);
            this.#process.channel.off('closed', c);
        };

        this.#client.on('packet', p = this.#handleClientPacket.bind(this));
        this.#client.on('disconnected', d = this.#onClientDisconnected.bind(this));
        this.#process.channel.on('closed', c = this.#onClientDisconnected.bind(this));

        const stateScriptId = stateObserverScriptId(process.game_id, client.type, process.pid);
        this.#restoreStateObserverCache(stateScriptId, process.game_id, client.type);
        this.#startStateObserver();
        this.#startNavigationWhenReady();
        this.#startFmControllerWhenReady();
    }

    handlesExists(sourceId) {
        if (this.#agentHandlers.has(sourceId)) return true;
        for (let entry of this.#handlers.entries()) {
            const [key] = entry;
            if (key.startsWith(`${sourceId}:`)) {
                return true;
            }
        }
        return false;
    }

    #createContextFor(sourceId, controller) {

        const timers = new Set();
        const cancellers = new Map();
        const ref = this;
        const cacheKey = this.cacheKey(sourceId);

        const guard = function () {
            if (!ref.#client.isAlive) {
                throw new Error("Process not alive.");
            }
            else if (!controller.alive) {
                throw new Error("Script stopped.");
            }
        };

        guard.async = function () {
            if (!ref.#client.isAlive) {
                return Promise.reject(new Error("Process not alive."));
            }
            else if (!controller.alive) {
                return Promise.reject(new Error("Script stopped."));
            }
        };

        const safeClearInterval = (id) => {
            if (timers.has(id)) controller.queue--;
            return ScriptVM.gc(cacheKey), clearInterval(id);
        }

        const safeClearTimeout = (id) => {
            if (timers.has(id)) controller.queue--;
            return ScriptVM.gc(cacheKey), clearTimeout(id);
        }

        const safeSetTimeout = (fn, ms) => {
            try {
                guard();
            }
            catch (err) {
                return;
            }
            const id = setTimeout(() => {
                controller.queue--;
                timers.delete(id);
                fn();
                ScriptVM.gc(cacheKey);
            }, ms);
            timers.add(id);
            controller.queue++;
            return id;
        };

        const safeSetTimeoutWithCancellation = (fn, fncancel, ms) => {
            try {
                guard();
            }
            catch (err) {
                return;
            }
            const id = setTimeout(() => {
                controller.queue--;
                timers.delete(id);
                cancellers.delete(id);
                fn();
                ScriptVM.gc(cacheKey);
            }, ms);
            timers.add(id);
            cancellers.set(id, fncancel);
            controller.queue++;
            return id;
        };

        const safeSetInterval = (fn, ms) => {
            try {
                guard();
            }
            catch (err) {
                return;
            }
            const id = setInterval(fn, ms);
            timers.add(id);
            controller.queue++;
            return id;
        };

        const clearAllTimers = () => {
            for (const id of timers) {
                safeClearTimeout(id);
                safeClearInterval(id);
            }
            timers.clear();
            ScriptVM.gc(cacheKey);
        };


        const cancelAll = async () => {
            for (let cancellation of cancellers.values()) {
                try {
                    await cancellation?.();
                }
                catch (error) {
                    ScriptVM.debug(cacheKey, "cancellation", "request", "error", error.message);
                }
            }
            cancellers.clear();
        }

        const il2cpp = createIl2cpp(this.#process, guard, controller, () => ScriptVM.gc(cacheKey));

        const dispose = () => {
            il2cpp.dispose();
            const saved = ref.#unloadCache(sourceId);
            ref.#unloadHandlers(cacheKey);
            ref.#agentHandlers.delete(sourceId);
            ScriptVM.gc(cacheKey);
            return saved;
        }

        const stop = (reason) => {
            return this.stop(reason);
        }

        const context = vm.createContext({
            ...this.#globals,
            Environment: {
                ...this.#process.env,
                GAME_ID: this.#process.game_id,
                pid: this.#process.pid,
                isVirtualProcess: this.#process.pid < 0
            },
            Queue,
            Buffer,
            GamePacket,
            Debug: debugInstance(cacheKey),
            Cache: cacheInstance(this.#cache, cacheKey, guard),
            Temp: cacheInstance(this.#tmp, cacheKey, guard, true),
            StaticCache: cacheInstance(ScriptVM.#StaticCache, null, guard, true),
            PersistentCache: persistentCacheInstance(),
            Net: netInstance(this.#client, this.#handlers, cacheKey, this.accountId, guard),
            Agent: {
                onRequest: (fn) => {
                    if (!controller.alive) throw new Error('Script stopped.');
                    if (typeof fn !== 'function') throw new Error('Agent request handler must be a function.');
                    // Agent handlers are local VM callbacks; registration must
                    // work before the game's network connection reports ready.
                    ref.#agentHandlers.set(sourceId, fn);
                },
                offRequest: () => {
                    ref.#agentHandlers.delete(sourceId);
                    ScriptVM.gc(cacheKey);
                }
            },

            Http: httpInstance(cacheKey, guard, controller),
            Proccess: processInstance(this.#process, cacheKey, guard),
            Electron: electronInstance(this.#process, cacheKey, guard),
            Il2cpp: il2cpp.api,
            setTimeout: safeSetTimeout,
            setTimeoutWithCancellation: safeSetTimeoutWithCancellation,
            setInterval: safeSetInterval,
            clearTimeout: safeClearTimeout,
            clearInterval: safeClearInterval,
            clearAllTimers,
            cancelAll,
            __stop: stop,
            dispose,
        });
        const mapApi = createMapApi({
            gameId: this.#process.game_id,
            realm: this.#client.type,
            pid: this.#process.pid,
            vm: this,
            getState: () => this.getScriptCache(stateObserverScriptId(this.#process.game_id, this.#client.type, this.#process.pid)).world_state,
            mappings: () => this.#client.mappings,
            requestNavigator: request => this.requestScript(navigationScriptId(this.#process.game_id, this.#client.type, this.#process.pid), request, 60000)
        });
        const MapConstructor = vm.runInContext('Map', context);
        for (const [name, value] of Object.entries(mapApi)) {
            Object.defineProperty(MapConstructor, name, { value, configurable: false, enumerable: true, writable: false });
        }
        if (this.#process.game_id === 101 && this.#client.type === 'world') {
            const fmApi = createFmApi({
                vm: this,
                gameId: this.#process.game_id,
                realm: this.#client.type,
                pid: this.#process.pid,
                getState: () => this.getScriptCache(stateObserverScriptId(this.#process.game_id, this.#client.type, this.#process.pid)).world_state,
                requestController: request => this.requestScript(
                    fmControllerScriptId(this.#process.game_id, this.#client.type, this.#process.pid), request, 60000
                )
            });
            Object.defineProperty(context, 'FM', { value: fmApi, configurable: false, enumerable: true, writable: false });
        }
        return context;
    }

    load(source, sourceId, run = true) {

        if (!sourceId) {
            throw new Error("sourceId required");
        }

        if (!this.initialized) {
            throw new Error("vm not initialized yet.");
        }

        if (this.#scripts.has(sourceId)) {
            throw new Error(`script '${sourceId}' is already running on this account.`);
        }

        this.#loadFsCache(sourceId);

        const ref = this;
        const script = new ExecutionScript(
            this,
            sourceId,
            source,
            (id, controller, concurrentCache = false) => this.#createContextFor(id, controller, concurrentCache)
        );
        const _sourceId = this.cacheKey(sourceId);

        script.once('stopped', function () {
            ref.#scripts.delete(sourceId);
            ScriptVM.#instances.delete(_sourceId);
            if (ref.#scripts.size == 0) {
                ref.running = false;
            }
            ref.emit("vm-stopped", script, ref);
        });

        script.on('output', (...args) => ref.#scriptLog(sourceId, ...args));

        this.#scripts.set(sourceId, script);
        ScriptVM.#instances.set(_sourceId, script);

        if (run && script.start()) {
            this.running = true;
        }

        return script;
    }

    start() {
        if (this.running) return;

        if (!this.initialized) {
            throw new Error("vm not initialized yet.");
        }
        if (!this.#scripts.size) {
            throw new Error("No script loaded");
        }

        this.running = true;

        for (let script of this.#scripts) {
            script.start();
        }

        this.emit("started");
    }

    async stopScript(sourceId, reason = null) {
        const script = this.#scripts.get(sourceId);
        if (!script || !script.running) return;
        try {
            await script.context.cancelAll?.();
            const closeHandler = this.#handlers.get(`${this.cacheKey(sourceId)}:closed`);
            closeHandler?.({ type: "closed", reason });
        }
        catch (error) {
            ScriptVM.debug(
                this.cacheKey(sourceId),
                "Global",
                "close",
                "error",
                `Error in close handler: ${error.message}`
            );
        }
        await script.stop(reason);
    }

    async stop(reason = null) {

        this.#stateObserverStarted = false;
        this.clearPacketHistory();
        if (this.#navigationStartTimer) clearInterval(this.#navigationStartTimer);
        this.#navigationStartTimer = null;
        this.#navigationStarted = false;
        if (this.#fmStartTimer) clearInterval(this.#fmStartTimer);
        this.#fmStartTimer = null;
        this.#fmStarted = false;
        this.#fmFailed = false;

        if (!this.initialized || !this.running) {
            this.emit("stopped", this);
            return;
        }

        await Promise.all(Array.from(this.#scripts.values()).map(s => s.stop(reason)));

        this.__ubsub?.();

        this.#scripts.clear();
        this.#handlers.clear();
        this.#agentHandlers.clear();
        this.#tmp.clear();
        this.#cache.clear();

        this.running = false;
        this.emit("stopped", this);

        this.removeAllListeners();
    }

    async #handleClientPacket(packet, stoponError = true) {
        this.#rememberStartupPacket(packet);
        this.#startStateObserver();
        this.#startNavigationWhenReady();
        this.#startFmControllerWhenReady();
        for (let key of this.#handlers.keys()) {
            const sourceId = key.split(':')[0];
            if (key.endsWith(':') ||
                key.endsWith(`:${packet.type}`) ||
                key.endsWith(`:${packet.mappedType}`)) {
                const handler = this.#handlers.get(key);
                try {
                    if (packet.type == "disconnected" ||
                        packet.mappedType == "disconnected"
                    ) {
                        const script = this.#scripts.get(sourceId);
                        await script.context.cancelAll?.();
                    }
                    await handler?.(packet);
                }
                catch (error) {

                    const _sourceId = this.cacheKey(sourceId);
                    const _packetType = packet.mappedType || packet.type;

                    ScriptVM.debug(_sourceId, "Net", "register", "error", `[${_packetType}] ${error.message}`);

                    if (!stoponError) continue;

                    let script = this.#scripts.get(sourceId);

                    try {
                        await script.stop("error");
                    }
                    catch (err) {
                        console.warn(`failed to gracefully stop script '${sourceId}'`);
                        console.error(err);
                    }
                }
            }
        }
        this.emit('packet', packet, this.#client);
    }

    async #onClientDisconnected(disconnectData) {
        if (!disconnectData) {
            // channel close
            disconnectData = {
                from: "client",
                realm: this.type
            }
        }

        await this.#handleClientPacket(
            GamePacket.Disconnected(this.#process.game_id, disconnectData),
            false
        );

        await this.stop("disconnected");
    }

    #loadCache() {
        let vmCache = StoreFile.instance.get("vm");
        if (!vmCache) {
            vmCache = [];
            StoreFile.instance.set("vm", vmCache);
        }
    }

    #restoreStateObserverCache(sourceId, gameId, realm) {
        const accountId = this.accountId;
        if (accountId === undefined || accountId === null || accountId === '') return false;
        const prefix = `organizer-state-${gameId}-${realm}-`;
        const suffix = `:${accountId}:world_state`;
        const entries = StoreFile.instance.get('vm') || [];
        let latest = null, latestAt = -1;
        for (const [key, value] of entries) {
            if (typeof key !== 'string' || !key.startsWith(prefix) || !key.endsWith(suffix) || !value || typeof value !== 'object') continue;
            const at = Number(value.connection?.sessionStartedAt || value.map?.observedAt || 0);
            if (Number.isFinite(at) && at > latestAt) { latest = value; latestAt = at; }
        }
        if (!latest) return false;
        const target = `${this.cacheKey(sourceId)}:world_state`;
        this.#cache.set(target, latest);
        return true;
    }

    #loadFsCache(sourceId) {
        const cacheKey = this.cacheKey(sourceId);
        for (let entry of StoreFile.instance.get('vm') || []) {
            const [key, value] = entry;
            if (key.startsWith(`${cacheKey}:`)) {
                this.#cache.set(key, value);
            }
        }
    }

    #unloadHandlers(sourceId) {
        for (let entry of this.#handlers.entries()) {
            const [key] = entry;

            if (key.startsWith(`${sourceId}:`)) {
                this.#handlers.delete(key);
            }
        }
        console.info(`[vm][${sourceId}] handlers cleared.`);

    }

    #unloadCache(sourceId) {
        const cacheKey = this.cacheKey(sourceId);
        const prefix = `${cacheKey}:`;
        const saved = new Map((StoreFile.instance.get('vm') || []).filter(([key]) => !key.startsWith(prefix)));
        for (let entry of this.#cache.entries()) {
            const [key, value] = entry;
            if (key.startsWith(prefix)) {
                saved.set(key, value);
                this.#cache.delete(key);
            }
        }
        StoreFile.instance.set("vm", Array.from(saved.entries()));
        return StoreFile.instance.save();
    }


    #scriptLog(sourceId, api, action, logType, output) {

        if (!logType || !console[logType]) {
            logType = "info";
        }

        console[logType](
            `[VM#${this.hash}][${sourceId}][${this.#process.pid}] ${api}.${action}`,
            output ?? ""
        );

        this.emit("output", { vm_hash: this.hash, key: this.cacheKey(), pid: this.#process.pid, id: this.#process.id, api, action, sourceId, logType, output });
    }
}

module.exports = ScriptVM;
