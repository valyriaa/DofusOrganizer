const events = require('events');
const fs = require('fs');
const os = require('os');
const proc = require('child_process');
const util = require('util');
const path = require('path');
const net = require('net');
const Watcher = require('./native');
const { PNG } = require('pngjs');
const hookScript = require('./hook');
const CreateProxyServer = require('./proxy');
const CdpInstance = require('./net/cdp');
const createRetroLaunchHook = require('./net/retro-launch-hook');
const DofusRetro = require('./net/games/retro');
const DofusUnityClient = require('./net/games/dofus');

const REQ_TIMEOUT = 30 * 1000;
const READY_TIMEOUT = 30 * 1000;

const isPackaged = process.isPackaged = (() => {
    const main = process.mainModule || require.main;
    return (main && (
        main.filename.includes('app.asar') ||
        main.filename.includes('resources\\app')
    ))
})();

var DLL_PATH;
if (isPackaged) {
    DLL_PATH = path.join(process.resourcesPath, "app.asar.unpacked", "in-process.dll")
}
else {
    DLL_PATH = path.join(__dirname, "native", "in-process", "build", "in-process.dll");
}

console.log('DLL_PATH: ', DLL_PATH)

function InternalChannelMock(type, ctx, wrapper) {
    switch (type) {
        case "disconnect":
        case "message":
            break;
        default:
            throw new Error(`invalid channel type`)
    }

    const { session } = ctx.options;
    const callbacks = [];

    const cbWrapper = function (cb) {
        if (!wrapper) {
            return cb;
        }
        return function (...args) {
            return wrapper(cb, ...args);
        }
    }

    this.connect = function (cb) {
        const pair = [cb, cbWrapper(cb)];
        callbacks.push(pair);
        session.on(type, pair[1]);
    };

    this.disconnect = function (cb) {
        const cbId = callbacks.findIndex(c => c[0] == cb);
        if (cbId > -1) {
            callbacks.splice(cbId, 1);
            session.off(type, callbacks[cbId][1]);
            return;
        }
        session.off(type, find);
    };
}

function SessionMock(options) {

    const session = options.session;

    this.options = options;
    this.detached = new InternalChannelMock("disconnect", this);

    this.isDetached = function () {
        return session.isDestroyed();
    }

    this.waitReady = function () {
        return session.waitReady();
    }
}

function ScriptMock(options) {

    function onMessage(cb, payload) {
        payload.type = payload.event;
        return cb({ type: 'send', isElectron: true, payload: Object.assign(payload, payload.args) });
    }

    this.options = options;
    this.message = new InternalChannelMock("message", this, onMessage);
    this.destroyed = new InternalChannelMock("disconnect", this);
    this.isDestroyed = false


}

function recreateOptions(options) {
    return {
        ...options,
        session: new SessionMock(options),
        script: new ScriptMock(options)
    };
}

async function getParentIdAsync(pids) {
    const pidList = (Array.isArray(pids) ? pids : [pids])
        .map(p => parseInt(p, 10))
        .filter(p => !isNaN(p));

    if (pidList.length === 0) return [];

    const platform = os.platform();
    const resultsMap = new Map(pidList.map(pid => [pid, null]));

    const execAsync = util.promisify(proc.exec);

    try {
        if (platform === 'win32') {
            const whereClause = pidList.map(pid => `ProcessId=${pid}`).join(' or ');

            const { stdout } = await execAsync(`wmic process where "${whereClause}" get ParentProcessId,ProcessId`, {
                stdio: ['pipe', 'pipe', 'ignore'],
                encoding: 'utf8'
            });

            const lines = stdout.trim().split(/\r?\n/);
            for (let i = 1; i < lines.length; i++) {
                const parts = lines[i].trim().split(/\s+/);
                if (parts.length >= 2) {
                    const ppid = parseInt(parts[0], 10);
                    const pid = parseInt(parts[1], 10);
                    if (!isNaN(pid) && !isNaN(ppid)) {
                        resultsMap.set(pid, ppid);
                    }
                }
            }
        } else {
            const { stdout } = await execAsync(`ps -p ${pidList.join(',')} -o pid=,ppid=`, {
                stdio: ['pipe', 'pipe', 'ignore'],
                encoding: 'utf8'
            });

            const lines = stdout.trim().split('\n');
            for (const line of lines) {
                const parts = line.trim().split(/\s+/);
                if (parts.length >= 2) {
                    const pid = parseInt(parts[0], 10);
                    const ppid = parseInt(parts[1], 10);
                    if (!isNaN(pid) && !isNaN(ppid)) {
                        resultsMap.set(pid, ppid);
                    }
                }
            }
        }
    } catch (error) {
        console.log(error)
    }

    return pidList.map(pid => ({
        pid: pid,
        ppid: resultsMap.get(pid)
    }));
}

function getParentIdSync(pids) {
    const pidList = (Array.isArray(pids) ? pids : [pids])
        .map(p => parseInt(p, 10))
        .filter(p => !isNaN(p));

    if (pidList.length === 0) return [];

    const platform = os.platform();
    const resultsMap = new Map(pidList.map(pid => [pid, null]));

    try {
        if (platform === 'win32') {
            const whereClause = pidList.map(pid => `ProcessId=${pid}`).join(' or ');

            const output = proc.execSync(`wmic process where "${whereClause}" get ParentProcessId,ProcessId`, {
                stdio: ['pipe', 'pipe', 'ignore'],
                encoding: 'utf8'
            });

            const lines = output.trim().split(/\r?\n/);
            for (let i = 1; i < lines.length; i++) {
                const parts = lines[i].trim().split(/\s+/);
                if (parts.length >= 2) {
                    const ppid = parseInt(parts[0], 10);
                    const pid = parseInt(parts[1], 10);
                    if (!isNaN(pid) && !isNaN(ppid)) {
                        resultsMap.set(pid, ppid);
                    }
                }
            }
        } else {
            const output = proc.execSync(`ps -p ${pidList.join(',')} -o pid=,ppid=`, {
                stdio: ['pipe', 'pipe', 'ignore'],
                encoding: 'utf8'
            });

            const lines = output.trim().split('\n');
            for (const line of lines) {
                const parts = line.trim().split(/\s+/);
                if (parts.length >= 2) {
                    const pid = parseInt(parts[0], 10);
                    const ppid = parseInt(parts[1], 10);
                    if (!isNaN(pid) && !isNaN(ppid)) {
                        resultsMap.set(pid, ppid);
                    }
                }
            }
        }
    } catch (error) {
        // If the OS commands error out entirely, we fall back to returning our map filled with nulls
    }

    return pidList.map(pid => ({
        pid: pid,
        ppid: resultsMap.get(pid)
    }));
}

class DofusProcessChannel extends events.EventEmitter {

    #pid;
    #session;
    #script;
    #parentPid;
    #requests = new Map();
    #nextRequestId = 0;
    #isReady;
    #env;
    #game_id;
    #account;

    #captureFrame = true;
    #captureFrameListener;
    #lastCaptureFrame = null;
    #isVisible = true;
    #localPort;

    static getAvailablePortSync() {
        const output = proc.execSync(
            `node -e "const net = require('net');const server = net.createServer();server.listen(0, '127.0.0.1', () => {process.stdout.write(String(server.address().port));server.close();});"`,
            { encoding: 'utf8' }
        );
        return parseInt(output.toString().trim(), 10);
    }

    static getAvailablePort() {
        return new Promise((resolve, reject) => {
            const server = net.createServer();
            server.once('error', reject);
            server.listen(0, '127.0.0.1', () => {
                const { port } = server.address();
                server.close(error => error ? reject(error) : resolve(port));
            });
        });
    }

    static #mut = (function (max = 20) {
        const locks = new Map();

        return {
            async wait(key) {
                if (!locks.has(key)) {
                    locks.set(key, { task: Promise.resolve(), q: [] });
                }

                const lock = locks.get(key);

                if (lock.q.length >= max) {
                    throw new Error(`many concurrent locks on key "${key}"`);
                }

                let next;
                const obj = new Promise(resolve => {
                    next = resolve;
                });

                const prev = lock.task;

                lock.q.push(next);
                lock.task = lock.task.then(() => obj);

                await prev;

                return () => {
                    lock.q.shift();
                    next();
                    lock.q.length === 0 && locks.delete(key);
                };
            }
        };
    })()

    constructor(options) {
        super();

        const {
            game_id,
            pid,
            parentPid,
            session,
            script,
            account
        } = options;

        this.#localPort = DofusProcessChannel.getAvailablePortSync();
        this.#game_id = game_id;
        this.#pid = pid;
        this.#parentPid = parentPid;
        this.#session = session;
        this.#script = script;
        this.#account = account;

        this.#captureFrameListener = this.#onFrame.bind(this);

        this.#script.message.connect((message, buffer) => {
            if (message.type === "send") {
                const { type, id, error, ok, data, event, env, account, pid, isVisible } = message.payload;
                if (type == "ready") {
                    if (message.isElectron) {
                        this.#pid = pid;
                        this.#account = account;
                    }
                    this.#env = env;
                    this.emit("ready", env);
                    this.#isReady = true;
                    this.#setEnvAccount(env._ACCOUNT);
                    return;
                }
                else if (type == "visibility") {
                    this.#isVisible = isVisible == 1;
                    console.log('visibility changed to: ', this.#isVisible);
                }
                else if (type == "connect") {
                    data && this.emit("connect", this, data);
                    console.log(`[${this.#pid}] connecting to: ${data.host}:${data.port}`)
                }
                else if (type == "dns") {
                    data && this.emit("dns", this, data);
                    console.log(`[${this.#pid}] dns resolve: ${data.from}:${data.to}`)
                }
                else if (type == "input_event") {
                    event && this.emit("input", this, event);
                }
                else if (type == "frame") {
                    const { width, height } = message.payload;
                    this.#captureFrameListener(buffer, width, height);
                }
                else if (type == "export_proto") {
                    const { status, json, packet_status, auth_wrapper, world_wrapper } = message.payload;
                    console.log(`[LOG] export proto completed with status: ${status}, packet: ${packet_status}, wrappers: ${auth_wrapper} | ${world_wrapper}`);
                    this.emit("export_proto_data", this, { status, json, auth_wrapper, world_wrapper });
                    return;
                }
                else if (type == "log") {
                    const { msg } = message.payload;
                    console.log(`[LOG] ${msg}`);
                    return;
                }
                else {
                    const req = this.#requests.get(id);
                    if (!req) {
                        console.warn(`request id '${id}' was not found or timedout.`);
                        return;
                    }
                    if (!ok || error) {
                        const failure = new Error(typeof error === 'object' && error ? error.message : error);
                        if (error && typeof error === 'object' && error.code) failure.code = error.code;
                        req.reject(failure);
                    } else req.resolve({ data, buffer });
                    console.info(`[${!ok || error ? "error" : "success"}] request '${id}' fullfilled.`)
                }
            }
        });

        this.#session.detached.connect(this.#clearRequests.bind(this, "detached"));
        this.#script.destroyed.connect(this.#clearRequests.bind(this, "destroyed"));
    }

    get localPort() {
        return this.#localPort;
    }

    get game_id() {
        return this.#game_id;
    }

    get pid() {
        return this.#pid;
    }

    get parentPid() {
        return this.#parentPid;
    }

    get env() {
        return this.#env;
    }

    get alive() {
        return !this.#session.isDetached() && !this.#script.isDestroyed;
    }

    get account() {
        return this.#account;
    }

    get isReady() {
        return this.#isReady;
    }

    get proxy() {
        return this.#account?.proxy;
    }

    get frame() {
        return this.#lastCaptureFrame;
    }

    get isVisible() {
        return this.#isVisible;
    }

    whenReady() {
        if (this.isReady) {
            return Promise.resolve(true);
        }
        return new Promise((resolve) => {
            function settle() {
                tmx && clearTimeout(tmx);
                this.off("ready", settle);
                resolve(true);
            }
            let tmx = setTimeout(() => (this.off("ready", settle), resolve(false)), READY_TIMEOUT);
            this.on("ready", settle);
        });
    }

    toggleFrame(capture = false) {
        if (this.#captureFrame == capture) {
            return Promise.resolve();
        }
        return this.process("enableFrame", capture).then(() => {
            if (this.#captureFrame = capture) {
                this.on('frame', this.#captureFrameListener);
                return;
            }
            this.off('frame', this.#captureFrameListener);
        });
    }

    process(action, ...params) {
        return this.#process(action, params);
    }

    processIl2cpp(request, signal) {
        return this.#process('il2cpp_query', [request], signal);
    }

    #process(action, params, signal) {
        if (!this.isReady || !this.alive) {
            return Promise.reject(new Error("channel dead or not ready."));
        }
        return DofusProcessChannel.#mut
            .wait(`process_${this.#pid}`)
            .then((release) => new Promise((resolve, reject) => {
                if (signal?.aborted || !this.isReady || !this.alive) {
                    release();
                    reject(new Error(signal?.aborted ? "IL2CPP request cancelled." : "channel dead or not ready."));
                    return;
                }
                const id = `req-${this.#nextRequestId++}`;
                const abort = () => this.#requests.get(id)?.reject(new Error('IL2CPP request cancelled.'));
                const finish = () => { signal?.removeEventListener('abort', abort); release(); };
                this.#requests.set(id, this.#withTimeout(id, { resolve: ((result) => (resolve(result), finish())), reject: ((err) => (reject(err), finish())) }));
                signal?.addEventListener('abort', abort, { once: true });
                try {
                    this.#script.post({ type: "request", payload: { id, action, params } });
                } catch (error) {
                    this.#requests.get(id)?.reject(error);
                }
            }));
    }

    #clearRequests(reason) {
        if (!this.#isReady && this.#requests.size == 0) {
            return;
        }
        for (let req of this.#requests.entries()) {
            const [id, callbacks] = req;
            callbacks.reject(new Error("request failed: " + reason));
            this.#requests.delete(id);
        }
        this.#isReady = false;
        this.emit("closed");
    }

    #withTimeout(reqId, callbacks) {
        let timeout = setTimeout(() => {
            let req;
            if (!(req = this.#requests.get(reqId))) {
                return;
            }
            this.#requests.delete(reqId);
            req.reject(new Error("request timedout."));
        }, REQ_TIMEOUT);
        let clear = () => ((timeout && clearTimeout(timeout)), this.#requests.delete(reqId));
        return Object.entries(callbacks).reduce((a, b) => {
            const [id, func] = b;
            a[id] = (...args) => (clear(), func(...args));
            return a;
        }, {});
    }

    #onFrame(buffer, width, height) {
        let frame;
        this.#lastCaptureFrame = frame = this.#get_png(buffer, width, height);
        this.emit('frameAdded', this, frame, width, height);
    }

    #get_png(buffer, width, height) {
        const png = new PNG({ width, height });
        const raw = Buffer.from(buffer);

        for (let y = 0; y < height; y++) {
            const srcOffset = y * width * 4;
            const dstOffset = y * width * 4;
            raw.copy(png.data, dstOffset, srcOffset, srcOffset + width * 4);
        }

        return png;
    }

    #setEnvAccount(account) {
        if (!account || account == "null" || account == "undefined") {
            return;
        }
        try {
            this.#account = JSON.parse(Buffer.from(account, 'hex').toString('utf-8'));
        }
        catch { }
    }
}

// will be used to control electron via directly cdp
class ElectronProcessChannel extends DofusProcessChannel {

    #options;

    static #instances = new Map();

    static getByServicesPid(pid, parentPid) {
        let currentPid = parentPid || getParentIdSync(pid)[0]?.ppid;
        const visited = new Set([Number(pid)]);

        for (let depth = 0; currentPid && depth < 8; depth++) {
            currentPid = Number(currentPid);
            if (visited.has(currentPid)) return null;
            visited.add(currentPid);

            const electronChannel = ElectronProcessChannel.#instances.get(currentPid);
            if (electronChannel) return electronChannel;

            currentPid = getParentIdSync(currentPid)[0]?.ppid;
        }

        return null;
    }

    constructor(options) {
        super(recreateOptions(options));

        this.#options = options;

        ElectronProcessChannel.#instances.set(this.pid, this);

        options.session.once('disconnect', () => ElectronProcessChannel.#instances.delete(this.pid));
        this.once('closed', () => ElectronProcessChannel.#instances.delete(this.pid));
    }

    whenReady() {
        return Promise.all([super.whenReady(), this.#options.session.waitReady()]);
    }

    evaluate(predicate, ...args) {
        return this.#options.session.waitReady().then(() => this.#options.session.evaluate(predicate, ...args));
    }

    send(method, params = {}) {
        return this.#options.session.waitReady().then(() => this.#options.session.send({ method, params }));
    }

    close() {
        return this.evaluate(() => setTimeout(window.close, 500));
    }
}

module.exports = class IngameProcess {

    #game_id;
    #id;
    #pid;
    #channel;
    #electronChannel;
    #index;
    #dimentions = { width: 0, height: 0 };

    static #indexes = 0;
    static #netOverrides = {};
    static #dnsOverrides = {};
    static #processes = new Map();
    static #retroLauncherHooks = new Map();
    static #emitter = new events.EventEmitter();

    static get globalEmitter() {
        return IngameProcess.#emitter;
    }

    static get DofusProcessChannel() {
        return DofusProcessChannel;
    }

    static get ElectronProcessChannel() {
        return ElectronProcessChannel;
    }

    static get getParentIdSync() {
        return getParentIdSync;
    }

    static get getParentIdAsync() {
        return getParentIdAsync;
    }

    static createProcessInstance(id, channel) {
        if (!(channel instanceof DofusProcessChannel)) {
            throw new Error(`invalid channel instance.`);
        }
        // IngameProcess.#processes.set
        return new IngameProcess(id, channel);
    }

    static addVirtualProcess(pid, process) {
        IngameProcess.#processes.set(pid, process);
    }

    static deleteVirtualProcess(pid) {
        IngameProcess.#processes.delete(pid);
    }

    static #hookScript = function (processName) {
        try {
            const gameId = IngameProcess.getGameId(processName);
            return `
const IN_PROCESS_DLL_PATH = "${DLL_PATH.replace(/\\/g, "\\\\")}";
const NET_OVERRIDE_LIST = ${JSON.stringify(IngameProcess.#netOverrides[gameId] || {})};
const DNS_OVERRIDE_LIST = ${JSON.stringify(IngameProcess.#dnsOverrides[gameId] || {})};
${hookScript(gameId)}`;
        }
        catch { return null; }
    }

    static overrideDns = function (processName, hostname, ip) {
        var ref, gameId = IngameProcess.getGameId(processName);
        if (!(ref = IngameProcess.#dnsOverrides[gameId])) {
            ref = IngameProcess.#dnsOverrides[gameId] = {};
        }
        if (ref[hostname]) return;
        ref[hostname] = ip;
    }

    static resolveHostName = function (processName, ip) {
        var ref, gameId = IngameProcess.getGameId(processName);
        if (!(ref = IngameProcess.#dnsOverrides[gameId])) {
            ref = IngameProcess.#dnsOverrides[gameId] = {};
        }
        for (let entry of Object.entries(ref)) {
            if (entry[1] == ip) {
                return entry[0];
            }
        }
        return null;
    }

    static overrideNet = function (
        processName, targetHost, targetPort, newPort) {

        var key = `${targetHost}:${targetPort}`;
        var gameId = IngameProcess.getGameId(processName);
        var ref;
        if (!(ref = IngameProcess.#netOverrides[gameId])) {
            ref = IngameProcess.#netOverrides[gameId] = {};
        }
        if (ref[key] && ref[key].server
        ) {
            return;
        }

        ref[key] = { port: newPort };
    }

    static clearNetOverrides = function (processName) {
        var gameId = IngameProcess.getGameId(processName);
        IngameProcess.#netOverrides[gameId] = {};
        IngameProcess.#dnsOverrides[gameId] = {};
    }

    static getProxyServerByHostname(gameId, hostname) {
        let servers;
        if (!(servers = IngameProcess.#netOverrides[gameId])) {
            return null;
        }
        return Object.values(servers).filter(s => s.hostname == hostname || s.connectOptions?.hostname == hostname).shift();
    }

    static getGameNetClient(process, processName, client, cfg = {}) {
        const gameId = IngameProcess.getGameId(processName);
        switch (gameId) {
            case 101:
                return new DofusRetro(process, client, cfg);
            case 1:
                return new DofusUnityClient(process, client, cfg);
            default:
                console.warn(`unsupported game client for gameId '${gameId}'`);
                return null;
        }
    }

    static startProxyServers(processName, clientCfg = {}) {
        const gameId = IngameProcess.getGameId(processName);
        const proxies = Object
            .entries(IngameProcess.#netOverrides[gameId] || {})
            .filter(([, val]) => !val.server)
            .map(entry => {
                const [key, val] = entry;
                const [host, port] = key.split(':');
                const { port: newPort } = val;
                const hostname = IngameProcess.resolveHostName(processName, host);
                val.connectOptions = {
                    gameId,
                    processName,
                    listenPort: newPort,
                    targetHost: host,
                    targetPort: parseInt(port),
                    hostname,
                    isApiCall: clientCfg.proxified_urls.includes(hostname),
                    proxy: function (clientOptions) {
                        for (let vp of IngameProcess.#processes.values()) {
                            if (!vp.channel) {
                                continue;
                            }
                            if (vp.channel.localPort == clientOptions.remote || vp.pid == clientOptions.pid) {
                                return vp.channel.proxy || vp.electronChannel?.proxy;
                            }
                        }
                    },
                    callbacks: {
                        onClient(client, options) {
                            if (client.readonly) {
                                console.info(`[${client.pid}][READ-ONLY] proxy instance.`);
                                return;
                            }
                            let process = IngameProcess.#processes.get(client.pid);
                            if (process) {
                                if (process.game_id !== IngameProcess.getGameId(options.processName)) {
                                    console.log("net client ignored: ", process.game_id, options.processName);
                                    return;
                                }
                                let gameNetClient = IngameProcess.getGameNetClient(process, options.processName, client, clientCfg);
                                // remove closure
                                client.once('close', function () {
                                    console.info(`[${options.processName}][${process.pid}][${host}:${port}] client disconnected.`);
                                });
                                IngameProcess.#emitter.emit("netclient", options.processName, gameNetClient);
                                console.info(`[${options.processName}][${process.pid}][${host}:${port}] client connected.`);
                                return;
                            }
                            console.warn(`no process found for pid: ${client.pid}`);
                        }
                    }
                }
                return new Promise((resolve, reject) => {

                    const create = CreateProxyServer;

                    val.server = create(
                        val.connectOptions,
                        function (err) {
                            if (err) {
                                delete val.server;
                                return reject(err);
                            }
                            resolve();
                        }
                    );
                });
            });

        console.info(`[PROXY] setting up ${proxies.length} proxy(s)`);
        return Promise.all(proxies);
    }

    static getGameId = function (processName) {
        switch (processName) {
            case 'Dofus.exe':
                return 1;
            case 'Dofus Retro.exe':
                return 101;
            case 'Wakfu.exe':
                return 3;
            case 'TouchClient.exe':
                return 18;
            default:
                return 0
        }
    }

    static fromProcess(id, processName) {
        return new Promise.reject(new Error("not implemented yet."));
    }

    static fromOwnProcess(processListenOptions) {
        const {
            processName
        } = processListenOptions;

        if (IngameProcess.getGameId(processName) == 1) {
            return new Promise.reject(new Error("dofus3 not supported yet."));

        }
        if (!fs.existsSync(DLL_PATH))
            return new Promise.reject(new Error("dll hook path not found at: " + DLL_PATH));

        return
    }

    static fromNewProcess(processListenOptions) {
        const controller = new AbortController();
        const { signal } = controller;

        if (processListenOptions.processName === 'Dofus Retro.exe') {
            signal.addEventListener('abort', () => {
                IngameProcess.#removeRetroLauncherHooks().catch(error => {
                    console.warn('Failed to remove Retro launcher hooks:', error.message);
                });
            }, { once: true });
        }

        const cdpPort = processListenOptions.processName === 'Dofus Retro.exe'
            ? DofusProcessChannel.getAvailablePort()
            : Promise.resolve(0);

        cdpPort.then(port => {
            if (signal.aborted) return;
            Watcher.WaitForProcess(
                processListenOptions.processName,
                IngameProcess.#onNewProcess.bind(null, processListenOptions),
                signal,
                port
            );
        }).catch(error => processListenOptions.onProcess?.(error));

        return { controller, signal, cdpPort };
    }

    static async #onNewProcess(executeOptions, err, pid, cdpPort, isElectronMain, parentPid, cdpPortPresent, launcherPid) {
        if (err) {
            console.log("watcher error: " + err.message, err.stack)
            if (isElectronMain && pid) {
                Watcher.ResumeProcess(pid);
            }
            executeOptions?.onProcess?.(err)
            return;
        }

        const { processName, id, onProcess } = executeOptions;

        if (isElectronMain) {
            try {
                if (!cdpPortPresent) {
                    if (!launcherPid) {
                        console.warn(`[${processName}][${pid}] CDP isn't enabled in this running process and no Ankama launcher ancestor was found.`);
                        return;
                    }

                    await IngameProcess.#installRetroLauncherHook(launcherPid, cdpPort);
                    console.info(`[${processName}][${pid}] installed launch hook in Ankama process '${launcherPid}'; restart Retro once to start CDP.`);
                    return;
                }

                const game_id = IngameProcess.getGameId(processName);
                const readyNotification = JSON.stringify({ event: 'ready', args: { pid, env: {} } });
                const session = new CdpInstance(
                    cdpPort,
                    `window.__cdpNotify(JSON.stringify(${readyNotification}));`
                );
                const electronChannel = new ElectronProcessChannel({
                    game_id,
                    pid,
                    session,
                    script: session
                });
                session.on('error', error => console.warn(`[${processName}][${pid}] CDP error:`, error.message));
                session.waitReady().catch(error => {
                    console.warn(`[${processName}][${pid}] CDP connection failed:`, error.message);
                    session.destroy();
                });
                console.log(`[${processName}] CDP port ${cdpPort} registered for process '${pid}'`);
                return;
            }
            catch (error) {
                console.error(`[${processName}][${pid}] failed to initialize CDP:`, error.message);
                onProcess?.(error);
                return;
            }
            finally {
                Watcher.ResumeProcess(pid);
            }
        }

        try {

            if (!fs.existsSync(DLL_PATH)) {
                // console.log(err.message, err.stack)
                executeOptions?.onProcess?.(new Error("dll hook path not found at: " + DLL_PATH));
                return;
            }

            console.log(`[${processName}] attaching to new process '${pid}' ...`);

            const frida = await import("frida");
            const session = await frida.attach(pid);
            const scriptContent = IngameProcess.#hookScript(processName);
            const script = await session.createScript(scriptContent);
            const game_id = IngameProcess.getGameId(processName);

            const options = {
                game_id,
                pid,
                parentPid,
                session,
                script
            };

            const channel = new DofusProcessChannel(options);

            channel.once('closed', () => {
                IngameProcess.#processes.delete(pid);
            });

            await script.load();

            const gameProcess = new IngameProcess(
                id,
                channel
            );

            console.log(`[${processName}] attached to process '${pid}' ...`);

            Watcher.ResumeProcess(pid);

            if (!await gameProcess.whenReady()) {
                try {
                    await gameProcess.close().catch(err => 1);
                    process.kill(pid, 'SIGINT');
                } catch (err) {
                    console.error(`Failed to kill process ${pid}:`, err.message);
                }
                console.log(`[${processName}] aborting process '${gameProcess.#pid}', process did not signal ready`);
                return;
            }

            IngameProcess.#processes.set(pid, gameProcess);

            onProcess(gameProcess);
        }
        catch (error) {
            console.log(error.message, error.stack)
            onProcess(error)
        }
    }

    static async #installRetroLauncherHook(launcherPid, cdpPort) {
        const existing = IngameProcess.#retroLauncherHooks.get(launcherPid);
        if (existing?.port === cdpPort) return;
        if (existing) {
            await existing.session.detach().catch(() => {});
            IngameProcess.#retroLauncherHooks.delete(launcherPid);
        }

        const frida = await import('frida');
        const session = await frida.attach(launcherPid);
        const script = await session.createScript(createRetroLaunchHook(cdpPort));

        let resolveReady;
        let rejectReady;
        const ready = new Promise((resolve, reject) => {
            resolveReady = resolve;
            rejectReady = reject;
        });
        const timeout = setTimeout(() => rejectReady(new Error('Timed out installing the Retro launcher process hook.')), 5000);
        script.message.connect(message => {
            if (message.type === 'error') {
                clearTimeout(timeout);
                rejectReady(new Error(message.description || 'Frida launcher hook failed to load.'));
                return;
            }
            const payload = message.payload;
            if (message.type !== 'send' || !payload) return;
            if (payload.event === 'retro_cdp_argument_added') {
                console.info(`[Retro][CDP] injected startup port through ${payload.api}.`);
            } else if (payload.event === 'retro_cdp_launch_hook_ready') {
                clearTimeout(timeout);
                if (!payload.installed) rejectReady(new Error('No supported Windows process-creation API was found in the Ankama launcher.'));
                else resolveReady(payload.installed);
            }
        });

        try {
            await script.load();
            const installed = await ready;
            const hook = { port: cdpPort, session, script };
            IngameProcess.#retroLauncherHooks.set(launcherPid, hook);
            session.detached.connect(() => {
                if (IngameProcess.#retroLauncherHooks.get(launcherPid) === hook) {
                    IngameProcess.#retroLauncherHooks.delete(launcherPid);
                }
            });
            console.info(`[Retro][CDP] launcher process '${launcherPid}' hooked (${installed} process-creation APIs).`);
        } catch (error) {
            clearTimeout(timeout);
            await session.detach().catch(() => {});
            throw error;
        }
    }

    static async #removeRetroLauncherHooks() {
        const hooks = Array.from(IngameProcess.#retroLauncherHooks.values());
        IngameProcess.#retroLauncherHooks.clear();
        await Promise.allSettled(hooks.map(hook => hook.session.detach()));
    }

    constructor(id, channel) {
        this.#game_id = channel.game_id;
        this.#pid = channel.pid;
        this.#channel = channel;
        this.#id = id;
        this.#index = IngameProcess.#indexes++;
        this.#channel.once('closed', () => IngameProcess.#indexes--);
    }


    get id() {
        if (typeof this.#id == "function") {
            return this.#id(this.#pid, this.#channel.env);
        }
        return this.#id;
    }

    get game_id() {
        return this.#game_id;
    }

    get pid() {
        return this.#pid;
    }

    get env() {
        return this.#channel.env;
    }

    get index() {
        return this.#index;
    }

    get channel() {
        return this.#channel;
    }

    get account() {
        return this.#channel?.account;
    }

    // electron channel must also be initialized here
    get electronChannel() {
        if (this.#electronChannel?.alive)
            return this.#electronChannel;
        return this.#electronChannel = ElectronProcessChannel.getByServicesPid(this.pid, this.#channel.parentPid);
    }

    get height() {
        return this.#dimentions.height;
    }

    get width() {
        return this.#dimentions.width;
    }

    whenReady() {
        if (this.#channel.isReady) {
            return Promise.resolve(true);
        }
        return this.#channel.whenReady();
    }

    delayed(action, timeout) {
        return new Promise((resolve, reject) => {
            let delay = !timeout ||
                timeout == 'r' ||
                isNaN(parseInt(timeout)) ||
                !isFinite(parseInt(timeout))
                ? this.#randomDelay()
                : parseInt(timeout);

            return setTimeout(() => {
                try {
                    let prom = action(this);
                    if (!prom || prom == null) {
                        resolve(prom);
                        return;
                    }
                    return prom.then(resolve).catch(reject);
                }
                catch (err) { reject(err) }
            }, delay)
        })
    }

    click(x, y) {
        return this.#untilConfirmed(
            () => this.#processWithArgs("click_window", x, y),
            (inputEvent) => {
                return inputEvent.type == "mousedown"
                // && the coords might be translated (client x screen)
                // inputEvent.y == y &&
                // inputEvent.x == x;
            }
        );
    }

    ClickRawWindowAt(x, y) {
        return this.#processWithArgs("raw_click_window", x, y, +(!this.#channel.isVisible));
    }

    type(text) {
        let _completed = "";
        return this.#untilConfirmed(
            () => this.#processWithArgs("type_window", text),
            (inputEvent) => {
                if (inputEvent.type !== "type") return;
                _completed += inputEvent.text;
                return _completed.toLowerCase() == text.toLowerCase();
            }
        );
    }

    hide() {
        return this.#processWithArgs("hide_window");
    }

    show() {
        return this.#processWithArgs("show_window");
    }

    resize(w, h) {
        return this.#processWithArgs("resize", w, h);
    }

    close() {
        if (this.electronChannel) {
            return this.electronChannel.close();
        }
        return this.#processWithArgs("close_window");
    }

    exportProtoMessages() {
        if (this.#game_id != 1) {
            return Promise.reject(new Error(`wrong process.`));
        }
        if (this.#channel.listenerCount("export_proto_data") > 0) {
            return Promise.reject(new Error(`concurrent exports disallowed.`));
        }
        return new Promise((resolve, reject) => {
            let tmx;
            function onExport(_, result) {
                tmx && clearTimeout(tmx);
                if (result.status != 0) {
                    reject(new Error(`exporting proto messages failed with status '${result.status}'.`));
                    return;
                }
                try {
                    const json = JSON.parse(result.json);
                    resolve({
                        json,
                        auth_wrapper: result.auth_wrapper,
                        world_wrapper: result.world_wrapper
                    });
                }
                catch (error) {
                    console.error(error);
                    reject(new Error(`failed to parse proto message json buffer.`));
                }
            }
            this.#channel.on('export_proto_data', onExport)
            this.#processWithArgs("export_proto", "Ankama.Dofus.Protocol");
            tmx = setTimeout(() => {
                this.#channel.off('export_proto_data', onExport)
                reject(new Error('timedout exporting proto messages.'));
            }, 60 * 1000);
        });
    }

    il2cppQuery(request, signal) {
        return this.#channel.processIl2cpp(request, signal).then(result => result.data);
    }

    #processWithArgs(command, ...args) {
        return this.#channel.process(command, ...args);
    }

    #untilConfirmed(task, confirmCb, maxAttempts = 2) {
        return new Promise((resolve, reject) => {
            let self = this, interv;
            const subscribe = () => {
                self.channel.on('input', checker); // will leak here
            }
            const unsubscribe = () => {
                interv && clearTimeout(interv);
                self.channel.off('input', checker);
            }
            const checker = function (_, input) {
                if (confirmCb(input)) {
                    unsubscribe();
                    resolve();
                    return;
                }
            }
            const retry = function () {
                if (maxAttempts > 0) {
                    task();
                    interv = setTimeout(retry, 4000);
                    maxAttempts -= 1;
                }
                else {
                    unsubscribe();
                    reject(new Error("failed to get confirmation."));
                }
            }
            subscribe();
            retry();
        });
    }

    #randomDelay(min = 50, max = 100) {
        min = Math.ceil(min);
        max = Math.floor(max);
        return Math.floor(Math.random() * (max - min + 1)) + min;
    }
}
