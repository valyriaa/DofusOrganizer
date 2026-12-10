const ConfigFile = require('./settings');
const EventEmitter = require("events").EventEmitter;
const PNG = require("pngjs").PNG;
const matcher = require('../core/match');
const fs = require('fs');
const path = require('path');
const Mut = require('./utils/mut');
const Sourcer = require('../core/sourcer');
const Vm = require('../core/vm');
const IngameProcess = require('../core/process');
const createIl2cpp = require('../core/il2cpp');
const dns = require("dns").promises;
const protobuf = require("protobufjs");
const ProtoMessage = require('../core/net/proto');
const { loadRealmMappings } = require('../core/net/mapping/dofus/mappings');
const protoMapper = require('../core/net/mapping/dofus/index');
const { assessVersion, loadConfirmed, applyConfirmed } = require('../core/net/mapping/dofus/versioned');
const RetroPacket = require('../core/net/mapping/retro');
const mapper_ipc = require('./utils/mapper_ipc');

const MIN_DETECTION_CONFIDENCE_SECORE = .65;

const APP_ASSETS_PATH = path.join(__dirname, "assets");

async function getIP(hostname) {
    try {
        const res = await dns.lookup(hostname);
        return res.address;
    } catch (e) {
        console.error(e)
        return null;
    }
}

module.exports = class Container extends EventEmitter {
    #settings = ConfigFile.instance;
    #processes = new Map();
    #id;
    #processName;
    #listening = false;
    #listenSingal;
    #mainWindow;
    #cropperWindow;
    #vmWindow;

    #syncronized = false;
    #processMasterInputsListener;

    #processFramesListener;
    #currentMaster;
    #currentStates = new Map();
    #templatesLoaded;
    #loadedHints = [];

    #framesSourcer = new Sourcer();
    #framesGenerator;
    #processing = false;
    #exiting = null;

    #snifferEnabled = false;
    #dofusProtocolStatus = null;
    #retroProtocolStatus = null;

    #vms = [];

    static #instances = [];

    constructor(windows, id, processName) {
        super();

        if (Container.#instances.includes(id)) {
            throw new Error(`instance for '${id}' already created.`)
        }

        this.#mainWindow = windows.main;
        this.#cropperWindow = windows.hintCropper;
        this.#vmWindow = windows.vmWindow;
        this.#id = id;
        this.#processName = processName;
        this.#processFramesListener = this.#onChannelFrame.bind(this);

        Container.#instances.push(this);

        this.#framesGenerator = this.#_framesGenerator();

        this._onSettingsUpdated = this.#settingsUpdated.bind(this);
        this._onNewVmClient = this.#onNewVmClient.bind(this);


        this.#settings.events.on('update', this._onSettingsUpdated);
        IngameProcess.globalEmitter.on('netclient', this._onNewVmClient);

        this.#registerMitm();

        this.listenForProcess(this.#settings.get('auto_listen'));

        if (this.gameId === 1) {
            ProtoMessage.createRealms(ConfigFile.dofus_protocol_dir);
        }
    }

    get id() {
        return this.#id;
    }

    get syncronized() {
        return this.#syncronized;
    }

    get isListening() {
        return this.#listening && !!this.#listenSingal;
    }

    get processes() {
        return this.#processes.size;
    }

    get processList() {
        return Array.from(this.#processes.values());
    }

    get master() {
        const master_index = this.#settings.get('master_index');
        return Array.from(this.#processes.values()).filter(p => p.index == master_index)[0];
    }

    get team() {
        const master_index = this.#settings.get('master_index');
        return Array.from(this.#processes.values()).filter(p => p.index !== master_index)
    }

    get vmContexts() {
        return this.#vms;
    }

    get mitmEnabled() {
        return this.#settings.get("mitm_enabled") == true;
    }

    get gameId() {
        return IngameProcess.getGameId(this.#processName);
    }

    get dofusProtocolStatus() {
        return this.#dofusProtocolStatus;
    }

    get gamePath() {
        let pkey;
        switch (this.gameId) {
            case 1:
                pkey = "dofusPath";
                break;
            case 101:
                pkey = "retroPath";
                break;
            default:
                return null;
        }
        let p = this.#settings.get(pkey);
        return p ? path.join(p, this.#processName) : null;
    }

    get executablePathExists() {
        let exePath = this.gamePath;
        return exePath && fs.existsSync(exePath);
    }

    get hooksPath() {
        return path.join(ConfigFile.assets_dir, "hooks");
    }

    set toggleSniffer(value) {
        this.#snifferEnabled = value;
        console.log(`[Sniffer] enabled: ${value} .`);
    }

    getState(id) {
        return this.#currentStates.get(id);
    }

    getByPid(pid) {
        return Array.from(this.#processes.values()).filter(p => p.pid == pid)[0];
    }

    getHint(id) {
        return this.#loadedHints.filter(s => s.id == id)[0];
    }

    process(processId, task, ...args) {
        var process = this.#processes.get(processId);
        if (!process) return Promise.resolve();
        return process.channel.process(task, ...args).catch(err => {
            console.log(err)
        });
    }

    stopContexts(contexts) {
        let tasks = [];
        for (let [, process] of this.#processes.entries()) {
            if (contexts.includes(process.pid)) {
                tasks.push(process.close());
            }
        }
        return Promise.all(tasks);
    }

    sync(syncronized = true, restart = false) {
        if (this.#syncronized !== syncronized || restart) {
            let master = this.master, team = this.team;
            if (!syncronized) {
                if (master && this.#processMasterInputsListener) {
                    master.channel.off('input', this.#processMasterInputsListener);
                }
                this.#syncronized = false;
            }
            else {
                if (team.length == 0) {
                    return Promise.resolve({ error: 'not_connected' });
                }
                else if (!master) {
                    return Promise.resolve({ error: 'missing_master' });
                }

                master.channel.on('input', this.#processMasterInputsListener = this.#onProcessInput.bind(this));

                this.#currentMaster = master;
                this.#syncronized = true;
            }
            this.#sendEvent("sync", { enabled: syncronized });
        }
        return Promise.resolve({ sync: syncronized });
    }

    async exportDofusProtocol(exportPath) {
        if (this.gameId !== 1) {
            throw new Error(`wrong process.`);
        }
        const anyp = Array.from(this.#processes.values()).filter(pr => pr.pid > 0 && pr.channel.isReady)[0];
        if (!anyp) throw new Error(`no available process.`);
        const llm_api_key = this.#settings.get('openai_key');
        const il2cpp = createIl2cpp(anyp, () => {
            if (!anyp.alive) throw new Error('Dofus process is not alive.');
        }, { alive: true, queue: 0 }, () => {});
        let unityVersionResult;
        try { unityVersionResult = await il2cpp.api.unityVersion(); }
        finally { il2cpp.dispose(); }
        const unityVersion = typeof unityVersionResult === 'string' ? unityVersionResult : unityVersionResult?.version;
        if (typeof unityVersion !== 'string' || !unityVersion.trim()) {
            throw new Error('Could not read the current Unity version from the active Dofus process.');
        }
        const protoMessages = await anyp.exportProtoMessages();
        await this.#saveProtoMessages(exportPath, llm_api_key, protoMessages);
        return unityVersion.trim();
    }

    listenForProcess(listen = true) {
        if (listen == this.#listening) {
            return Promise.resolve();
        }

        this.#listening = listen;

        if (listen == false) {
            return new Promise((resolve) => {
                try {
                    let ref = this;
                    this.#listenSingal.signal.addEventListener('abort', function () {
                        ref.#sendEvent("listen", { enabled: false });
                        resolve();
                    }, { once: true });
                    this.#listenSingal.controller.abort();
                }
                catch (error) {
                    console.error(error);
                    resolve();
                }
            });
        }

        const options = {
            id: (pid, env) => pid + "-" + env.ACCOUNT_ID,
            processName: this.#processName,
            onProcess: this.#onNewProcess.bind(this)
        }

        this.#listenSingal = IngameProcess.fromNewProcess(options);

        this.#sendEvent("listen", { enabled: true });

        return Promise.resolve();
    }

    exit() {
        if (this.#exiting) {
            return this.#exiting;
        }
        return this.#exiting = new Promise(async (resolve, reject) => {
            const cleanup = function () {
                ref.#settings.events.on('update', ref._onSettingsUpdated);
                IngameProcess.globalEmitter.on('netclient', ref._onNewVmClient);
                return Promise
                    .all([
                        ref.sync(false),
                        ref.listenForProcess(false)
                    ])
                    .then(resolve);
            }

            const onAllClosed = function () {
                cleanup();
                setImmediate(() => ref.#exiting = undefined);
            };

            const ref = this;

            if (this.#processes.size == 0) {
                cleanup();
                return;
            }

            this.once("idle", onAllClosed);

            // we could later use the frida session here to kill the process,
            // if hwnd didn't process the WM_CLOSE (freezed or busy)
            Promise
                .all(
                    Array.from(this.#processes.values()).map(p => p.close())
                )
                .catch(reject);
        });
    }

    async processFrame(processId) {
        let target, frame;

        if (!(target = this.#processes.get(processId)) || !(frame = target.channel.frame)) {
            return;
        }

        let { height, width } = frame;
        let encoded = PNG.sync.write(frame);
        this.#cropperWindow.setSize(frame.width, frame.height + 60);

        try {
            await this.#cropperWindow.webContents.send("image-content", { processId, height, width, data: encoded.toString("base64") });
        }
        catch (error) {
            console.warn(`failed to send frame image content: ${error.message}`);
        }
        this.#cropperWindow.show();
    }

    async processNextFrame() {
        if (this.#processing) return;
        while ((this.#processing = true)) {
            const { value, done } = await this.#framesGenerator.next();
            if (done || value === undefined) {
                await this.#waitNextFrame();
                continue;
            }
            try {
                await this.#onProcessFrame(...value);
            }
            catch (error) {
                console.warn(`processing frame failed: `)
                console.error(error);
            }
        }
    }

    async #saveProtoMessages(exportPath, llm_api_key, data) {
        const fsAsync = fs.promises;

        const { json: messages, auth_wrapper, world_wrapper } = data;

        const authMessages = messages['Ankama.Dofus.Protocol.Connection'] || [];
        const worldMessages = messages['Ankama.Dofus.Protocol.Game'] || [];

        const wrappers = { auth: auth_wrapper, world: world_wrapper };

        if (!fs.existsSync(exportPath)) {
            await fsAsync.mkdir(exportPath, { recursive: true });
        }

        const authPath = path.join(exportPath, "auth");
        const worldPath = path.join(exportPath, "world");

        if (fs.existsSync(authPath)) {
            await fsAsync.rmdir(authPath, { recursive: true });
        }
        if (fs.existsSync(worldPath)) {
            await fsAsync.rmdir(worldPath, { recursive: true });
        }

        await Promise.all([
            fsAsync.mkdir(authPath, { recursive: true }),
            fsAsync.mkdir(worldPath, { recursive: true })
        ]);

        for (let msg of authMessages)
            await fsAsync.writeFile(path.join(authPath, `${msg.name}.proto`), msg.proto);

        for (let msg of worldMessages)
            await fsAsync.writeFile(path.join(worldPath, `${msg.name}.proto`), msg.proto);


        await fsAsync.writeFile(
            path.join(exportPath, "wrappers.json"),
            JSON.stringify(wrappers)
        );

        await Promise.all([
            this.#writeProtoDescriptor(authPath, path.join(exportPath, "auth.json")),
            this.#writeProtoDescriptor(worldPath, path.join(exportPath, "world.json"))
        ]);

        await Promise.all([
            protoMapper('auth', path.join(APP_ASSETS_PATH, "proto", "auth"), authPath, wrappers, {
                out: path.join(exportPath, "auth-mapping"),
                protocolVersion: ConfigFile.dofus_version,
                apikey: llm_api_key,
                useLlm: !!llm_api_key,
            }),
            protoMapper('world', path.join(APP_ASSETS_PATH, "proto", "world"), worldPath, wrappers, {
                out: path.join(exportPath, "world-mapping"),
                protocolVersion: ConfigFile.dofus_version,
                apikey: llm_api_key,
                useLlm: !!llm_api_key,
            }),
        ]);
        await fsAsync.writeFile(path.join(exportPath, 'mapping-version.json'), JSON.stringify({
            game: 'unity', protocolVersion: ConfigFile.dofus_version, exportedAt: new Date().toISOString()
        }, null, 2));
    }

    async #writeProtoDescriptor(protoDir, outputPath) {
        const dir = await fs.promises.readdir(protoDir);
        const files = dir.filter(file => file.endsWith(".proto")).map(file => path.join(protoDir, file));

        const root = new protobuf.Root();
        await root.load(files);

        const jsonDescriptor = root.toJSON();

        const jsonString = JSON.stringify(jsonDescriptor, null, 2);

        await fs.promises.writeFile(outputPath, jsonString);
    }

    async #waitProcess(targetPid, cancellation = { cancel: false }) {
        let attempts = 10000;

        while (attempts > 0) {

            if (cancellation.cancel) {
                return null;
            }

            const arr = Array.from(this.#processes.values());

            const processes = arr.reduce((a, b) => {
                a[b.pid] = b;
                return a;
            }, {});

            if (processes[targetPid]) {
                return processes[targetPid];
            }

            for (let p of await IngameProcess.getParentIdAsync(arr.map(e => e.pid).filter(p => p > 0))) {

                if (p.ppid == targetPid || p.pid == targetPid) {
                    return processes[p.pid] || processes[p.ppid];
                }
            }

            await new Promise(r => setTimeout(r, 10));

            attempts--;
        }
    }

    async #waitContext(id, realm = "auth", cancellation = { cancel: false }) {
        let context = this.#vms.filter(vm => vm.client.process?.id == id && vm.client.type == realm).shift();
        let attempts = 10000;

        while (!context && attempts > 0) {

            if (cancellation?.cancel) {
                return null;
            }

            if (!this.#processes.has(id)) {
                return null;
            }

            context = this.#vms.filter(vm => vm.client.process?.id == id && vm.client.type == realm).shift();
            attempts--;

            if (attempts <= 0) {
                return null;
            }

            if (!context?.client) {
                context = null;
            }

            await new Promise(r => setTimeout(r, 10));
        }

        return context;
    }

    #onNewVmClient(processName, client) {
        if (this.#processName != processName || !client || !this.mitmEnabled) {
            return;
        }

        const targetProcess = Array.from(this.#processes.values()).filter(p => p.pid == client.pid)[0];
        if (!targetProcess) {
            console.warn(this.#processName, processName, this.#processes.size)
            console.warn(`net client '${client.type}/${client.server}' received after the process was destroyed for pid ${client.pid}.`)
            return;
        }

        let i = this.#vms.findIndex(v => v.pid == client.pid && v.type == client.type);
        let vm = this.#vms[i];
        if (vm && vm.initialized) {
            console.warn(`vm instance '${client.type}/${client.server}' already initialized for pid ${client.pid}.`)
            return;
        }

        vm = vm || new Vm(
            {
            }
        );

        if (i > -1) this.#vms[i] = vm;
        else this.#vms.push(vm);

        vm.once('stopped', (t) => {
            this.#vms = this.#vms.filter(v => v != t);
            this.#onVmChange();
            console.info(`vm '${client.type}#${vm.hash}' was removed for process '${client.pid}'`);
        });

        vm.on('vm-stopped', (sc, t) => {
            this.#onVmChange();
            console.info(`vm script '${sc.id}' stopped for process '${client.pid}'`);
        });

        vm.on('output', async (logData) => {
            if (logData) {
                try {
                    await this.#vmWindow.webContents.send("vm-output", logData);
                }
                catch (error) {
                    console.warn(`failed to send vm output: ` + error.message);
                }
            }
        });

        vm.on('packet', this.#onVmPacket.bind(this));

        vm.initialize(targetProcess, client);

        this.#onVmChange();
        console.info(`[${targetProcess.pid}] new vm '${client.type}#${vm.hash}#${client.server}' initialized for process '${client.pid}'`);
    }

    async #onVmPacket(packet, client) {
        try {
            if (!packet ||
                !this.#vmWindow.webContents ||
                !this.mitmEnabled ||
                !this.#snifferEnabled) {
                return;
            }
            const packetData = {
                packet: this.gameId == 1 ? packet.asObject() : packet,
                mappedPacket:  this.gameId == 1 ? packet.asMappedObject() : packet,
                mappedType: packet.mappedType,
                raw: packet.raw.toString('base64'),
                realm: packet.realm || client.type,
                from: packet.fromType || packet.from,
                packetType: this.gameId == 1 ? packet.type : packet.message,
                client: {
                    pid: client.pid,
                    type: client.type
                }
            }
            await this.#vmWindow.webContents.send("on-vm-packet", packetData);
        }
        catch (error) {
            console.warn(`failed to send vm packet: ${packet.type}`, error.message);
        }
        finally {
            this.emit("vm-packet", client, packet);
        }
    }

    /*
      TODO: - all windows size must be 'MARGINALLY' equals
            - notify about it
    */
    #onNewProcess(gameProcess) {
        if (!gameProcess || gameProcess instanceof Error) {
            console.error(gameProcess);
        }
        else {

            const parms = { id: gameProcess.id, index: gameProcess.index };

            if (gameProcess instanceof IngameProcess) {

                if (this.#settings.get('frame_capture_enabled') == true) {
                    gameProcess.channel.on('frameAdded', this.#processFramesListener);
                }

                this.#sendEvent("new-process", parms);
                this.emit("new-process");
            }

            gameProcess.channel.once('closed', async () => {

                if (gameProcess == this.master) {
                    await this.sync(false);
                }

                gameProcess.channel.off('frameAdded', this.#processFramesListener);

                this.#processes.delete(gameProcess.id);
                this.#currentStates.delete(gameProcess.id);
                this.#sendEvent("remove-process", parms);
                this.emit("remove-process");

                if (this.#processes.size == 0) {
                    this.#templatesLoaded = false;
                    this.emit('idle');
                }

            });

            this.#processes.set(gameProcess.id, gameProcess);
            console.log(`new process at: ${gameProcess.pid}`);
        }
    }

    #onProcessInput(_, input) {
        const followers = this.team;
        const master = this.master;
        if (this.syncronized && followers.length > 0) {
            let isAutoHide = this.#settings.get('auto_hide');
            for (let follower of followers) {
                switch (input.type) {
                    case 'mousedown':
                        let point = { x: input.x, y: input.y };
                        if (master.height != follower.height || master.width != follower.width) {
                            point = this.#scalePoint(point.x, point.y, master.width, master.height, follower.width, follower.height);
                            console.log('target point scaled for follower.')
                        }
                        point = this.#randomizeFollowerPoint(point);
                        follower.delayed(
                            f => !isAutoHide ? f.ClickRawWindowAt(point.x, point.y) : f.click(point.x, point.y),
                            this.#settings.get('replay_mouse_wait')
                        ).catch(err => console.log(`failed to send click to member: '${follower.index}'`, err));
                        console.info(`[+] click (${input.x}, ${input.y}) in member ${follower.index}`);
                        break;

                    case 'type':
                        if (this.#settings.get('replay_keyboard')) {
                            follower.delayed(
                                f => f.type(input.text),
                                this.#settings.get('replay_keyboard_wait')
                            ).catch(err => console.log(`failed to send type to member: '${follower.index}'`, err));
                            console.info(`[+] input (${input.text}) in member ${follower.index}`);
                        }
                        break;

                    default:
                        console.info(`input '${input.type}' ignored.`);
                        break;
                }
            }
        }
    }

    async #onProcessFrame(channel, frame, width, height) {
        const member = this.getByPid(channel.pid);
        if (!member || !width || !height) {
            return;
        }
        if (!this.#templatesLoaded) {
            this.#loadedHints = this.#loadHints(width, height);
            matcher.loadTemplates(this.#loadedHints, { width, height });
            this.#templatesLoaded = true;
            console.info(`(${this.#loadedHints.length}) hint(s) loaded..`)
        }
        const results = await matcher.findTemplates(frame);
        const newState = this.#createState(member, results.filter(r => r.score >= MIN_DETECTION_CONFIDENCE_SECORE));
        newState && await this.#sendEvent('process_state', { id: member.id, index: member.index, state: newState });
    }

    async #sendEvent(eventName, eventParams) {
        let eventData = { type: eventName, ...eventParams };
        try {
            await this.#mainWindow.webContents.send("event", eventData)
            this.emit("event", eventData);
            console.info(`event ${eventName} sent.`)
        }
        catch (error) {
            console.info(`failed to send event ${eventName}.`);
            console.error(error);
        }
    }

    async #registerMitm() {
        if (!this.mitmEnabled) {
            IngameProcess.clearNetOverrides(this.#processName);
            console.log('mitm stopped.')
            return;
        }

        const gameId = this.gameId;
        const map = ConfigFile.mitm_map.filter(p => {
            switch (this.gameId) {
                case 1:
                    return p.startsWith("dofus2-");
                case 3:
                    return p.startsWith("wakfu-");
                case 101:
                    return p.startsWith("dofusretro-");
                case 18:
                    return p.startsWith("dt-");
                default:
                    return false;
            }
        });

        const getTargetGamePort = (hostname) => {
            switch (gameId) {
                case 101:
                case 18:
                    return 443;
                case 3:
                    if (hostname === "wakfu-dispatcher.ankama-games.com") {
                        return 5558;
                    }
                    return 5556;
                case 1:
                default:
                    return 5555;
            }
        }

        await Promise.all(map.map(async (hostname) => {

            const ip = await getIP(hostname);
            const targetPort = getTargetGamePort(hostname);

            if (!ip) {
                console.warn(`[MITM] net override failed for: ${hostname}`);
                return;
            }

            IngameProcess.overrideDns(this.#processName, hostname, ip);
            IngameProcess.overrideNet(
                this.#processName,
                ip,
                targetPort,
                this.#newPort()
            );
        }));

        await Promise.all(ConfigFile.proxified_urls.map(async (hostname) => {
            const ip = await getIP(hostname);
            if (!ip) {
                console.warn(`[MITM][API] net override failed for: ${hostname}`);
                return;
            }
            IngameProcess.overrideDns(this.#processName, hostname, ip);
            IngameProcess.overrideNet(
                this.#processName,
                ip,
                443,
                this.#newPort()
            );
            console.warn(`[MITM][API] host override for: ${hostname} -> ${ip}`);
        }));

        switch (this.gameId) {
            case 1: {
                const baseDir = ConfigFile.dofus_protocol_dir;
                this.#dofusProtocolStatus = assessVersion({
                    protocolRoot: baseDir,
                    runtimeVersion: ConfigFile.dofus_version,
                    settingsVersion: this.#settings.get('current_dofus_version')
                });

                const [auth, world] = await Promise.all([
                    loadRealmMappings('auth', path.join(baseDir, 'auth-mapping')),
                    loadRealmMappings('world', path.join(baseDir, 'world-mapping'))
                ]);
                const confirmations = loadConfirmed(baseDir, ConfigFile.dofus_version);
                for (const [realm, mappings] of Object.entries({ auth, world })) {
                    mappings.protocolStatus = { ...this.#dofusProtocolStatus, realm, mappingVersion: mappings.protocolVersion || this.#dofusProtocolStatus.mappingVersion };
                    applyConfirmed(mappings, confirmations.realms[realm], ConfigFile.dofus_version);
                    mappings.protocolStatus.confirmedPacketTypeCount = Object.keys(mappings.confirmedPacketTypes || {}).length;
                }
                this.gameMappings = { auth, world };

                mapper_ipc.registerSuggestionHandlers(
                    this.gameMappings,
                    this.gameMappings,
                    {
                        originalDir: path.join(ConfigFile.assets_dir, 'proto'),
                        obfuscatedDir: ConfigFile.dofus_protocol_dir
                    }
                );
                break;
            }
            case 101: {
                const mappingFile = path.join(ConfigFile.assets_dir, 'retroMappings.json');
                const bundledMappings = JSON.parse(fs.readFileSync(mappingFile, 'utf8'));
                const activeMapping = RetroPacket.resolveActiveMapping(
                    this.#settings.get('retro_packetMappings'), bundledMappings
                );
                this.gameMappings = activeMapping.mappings;
                this.#retroProtocolStatus = activeMapping.status;
                if (activeMapping.replaced) {
                    console.warn(`[MAPPING][RETRO] persisted settings mapping was stale; upgrading to ${activeMapping.status.mappingVersion} from ${mappingFile}`);
                    await this.#settings.set('retro_packetMappings', this.gameMappings);
                }
                this.gameMappings.protocolStatus = this.#retroProtocolStatus;
                break;
            }
            default:
                this.gameMappings = undefined;
        }

        await IngameProcess.startProxyServers(this.#processName, {
            proxified_urls: ConfigFile.proxified_urls,
            mappings: this.gameMappings,
            protocolStatus: this.#dofusProtocolStatus,
            confirmedPacketMappings: loadConfirmed(ConfigFile.dofus_protocol_dir, ConfigFile.dofus_version)
        });

        console.log('mitm started.')
    }

    #settingsUpdated(key, value) {
        switch (key) {
            case 'auto_listen':
                this.listenForProcess(value);
                break;
            case 'master_index':
                if (this.#currentMaster?.index != value && this.#syncronized) {
                    this.sync(true, true);
                }
                break;
            case 'frame_capture_enabled':
                for (let process of this.#processes.values()) {
                    process.channel.toggleFrame(value == true || value == 'true');
                }
                break;
        }
        console.log('settings updated', key, typeof value == "object" ? "[object]" : value);
    }

    #createState(member, frameResults) {
        let onFight = frameResults.some(r => (r.id == "fight_start" || r.id == "on_fight"));
        let onTurnIndices = frameResults.filter(r => r.id.startsWith("turn_")).sort((a, b) => b.score - a.score)[0];

        let inactivity = this.#coordinatesState(frameResults, "on_inactivity", "prevent_inactivity_ok");
        let group = this.#coordinatesState(frameResults, "on_group", "accept_group");
        let exchange = this.#coordinatesState(frameResults, "on_exchange", "accept_exchange");
        let acceptedExchange = this.#coordinatesState(frameResults, "exchange_accepted", "validate_exchange");
        let groupFight = this.#coordinatesState(frameResults, "join_fight", "join_fight");

        let onTurn = onTurnIndices?.id == "turn_on" ? true : false;
        let current = this.getState(member.id);
        let newState = {
            onFight,
            onTurn,
            events: [
                group,
                inactivity,
                exchange,
                acceptedExchange,
                groupFight
            ]
        };
        if (current && this.#isSameState(current, newState)) {
            return;
        }
        this.#currentStates.set(member.id, newState);
        return newState;
    }

    #scalePoint(x, y, w, h, newWidth, newHeight) {
        const scaleX = newWidth / w;
        const scaleY = newHeight / h;

        return {
            x: x * scaleX,
            y: y * scaleY
        };
    }

    #coordinatesState(frameResults, id, coordsId) {
        let onId = false, onCoordsId = null;
        if ((onId = frameResults.filter(r => r.id == id)[0])) {
            onCoordsId = frameResults.filter(r => r.id == coordsId)[0];
            if (onCoordsId) {
                const { x, y } = onCoordsId;
                onCoordsId = this.#randomPoint(x, y, 10);
            }
            onId = true;
        }
        return { id, "active": onId, "coordinates": onCoordsId };
    }

    #randomizeFollowerPoint(point) {
        let margin_x = this.#settings.get('random_click_rect_margin_x') || ConfigFile.defaults.random_click_rect_margin_x;
        let margin_y = this.#settings.get('random_click_rect_margin_y') || ConfigFile.defaults.random_click_rect_margin_y;
        let { x, y } = point;
        const left = x - margin_x;
        const right = x + margin_x;
        const top = y - margin_y;
        const bottom = y + margin_y;
        const rx = Math.random() * (right - left) + left;
        const ry = Math.random() * (bottom - top) + top;
        return { x: Math.floor(rx), y: Math.floor(ry) };
    }

    #randomPoint(centerX, centerY, margin) {
        const minX = centerX - margin;
        const maxX = centerX + margin;
        const minY = centerY - margin;
        const maxY = centerY + margin;

        const randX = Math.random() * (maxX - minX) + minX;
        const randY = Math.random() * (maxY - minY) + minY;

        return { x: randX, y: randY };
    }

    #isSameState(state, newState) {
        return JSON.stringify(state) == JSON.stringify(newState);
    }

    #onChannelFrame(...frameArgs) {
        this.#framesSourcer.add(frameArgs);
        this.processNextFrame();
        this.emit('frameAdded', ...frameArgs);
    }

    async #onVmChange() {
        try {
            await this.#vmWindow.webContents.send("on-vm-change");
        }
        catch (error) {
            console.warn(`failed to send vm context change: ${error.message}`);
        }
    }

    async *#_framesGenerator() {
        while (true) {
            if (!this.#framesSourcer.stillHas()) {
                await this.#waitNextFrame();
            }
            yield this.#framesSourcer.next();
        }
    }

    #waitNextFrame() {
        return new Promise((resolve) => this.once('frameAdded', resolve));
    }

    #loadHints(w, h) {
        try {
            let indices = [];
            let ref = [];
            let lang = this.#settings.get('lang');
            let userDir = path.join(ConfigFile.base_dir, lang, `${w}x${h}`);
            let targetLang = `_${lang}.png`;
            let indicesPath = path.join(APP_ASSETS_PATH, "indices");


            if (fs.existsSync(userDir)) {
                indices = fs.readdirSync(userDir).filter(p => p.endsWith(targetLang)).map(s => path.join(userDir, s));
            }

            for (let defaultIndice of fs.readdirSync(indicesPath).filter(p => p.endsWith(targetLang))) {
                if (!indices.some(s => s.endsWith(defaultIndice))) {
                    indices.push(path.join(indicesPath, defaultIndice));
                }
            }

            for (let filePath of indices) {
                try {
                    const indice = path.basename(filePath);
                    const buffer = fs.readFileSync(filePath);
                    const png = PNG.sync.read(buffer);
                    const id = indice.split('.')[0]?.replace(`_${ConfigFile.instance.get('lang')}`, '');
                    let rect = null, original = { originalWidth: 0, originalHeight: 0 };
                    if (fs.existsSync(`${filePath}.r`)) {
                        try {
                            const result = JSON.parse(fs.readFileSync(`${filePath}.r`));
                            rect = result.rect;
                            original = result.from;
                        }
                        catch (err) { }
                    }
                    ref.push({ png, id, rect, ...original });
                }
                catch (error) {
                    console.warn(`failed to load game indice '${path.basename(filePath)}'...`);
                    console.error(error);
                }
            }
            return ref;
        }
        catch (error) {
            console.warn('failed to load game indices...');
            console.error(error);
            return [];
        }
    }

    #newPort(min = 1111, max = 4444) {
        if (!this._portCounter) {
            this._portCounter = Math.floor(Math.random() * (max - min + 1)) + min;
        }
        this._portCounter++;
        return this._portCounter;
    }
}
