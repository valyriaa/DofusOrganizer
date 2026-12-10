const path = require('node:path');
const EventEmitter = require('events').EventEmitter;
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');

const ALGORITHM = 'aes-256-cbc';

const INSTANCE_ID = process.env.IID || "default";

const DEFAULT_PATH = path.join(os.homedir(), ".dofus-organizer", INSTANCE_ID);
const ASSETS_PATH = process.env.APP_ASSETS_PATH = path.join(__dirname, "assets");

const GAME_VERSIONS_PATH = path.join(
    os.homedir(), "AppData","Roaming", "zaap", "repositories", "production"
)

const DOFUS3_VERSION = (() => {
    try {
        const version_path = path.join(GAME_VERSIONS_PATH, "dofus", "dofus3", "release.json");
        return JSON.parse(fs.readFileSync(version_path, "utf-8"))?.version;
    }
    catch (error) {
        console.warn(`dofus might not be installed.`);
        console.error(error);
        return process.exit(0);
    }
})();

const DOFUS3_PROTOCOL = process.env.DOFUS3_PROTOCOL = path.join(DEFAULT_PATH, DOFUS3_VERSION);

const retroMappings = fs.existsSync(path.join(ASSETS_PATH, "retroMappings.json")) ?
    JSON.parse(fs.readFileSync(path.join(ASSETS_PATH, "retroMappings.json"))) : {}

const avatars = fs.readdirSync(path.join(ASSETS_PATH, "images", "avatar"));

const DOFUS_SERVERS = [
    "tylezia",
    "hellmina",
    "brial",
    "rafal",
    "salar",
    "orukam",
    "talkasha",
    "draconiros",
    "imagiro",
    "kourial",
    "dakal",
    "mikhal"
];

const WAKFU_SERVERS = [
    "pandora",
    "rubilax",
    "ogrest"
];

const TOUCH_SERVERS = [
    "kelerog",
    "tiliwan",
    "blair",
    "talok"
];

const SERVERS_IDS = {
    'Dofus.exe': [
        {
            id: 351,
            name: 'Brial'
        },
        {
            id: 350,
            name: 'Rafal'
        },
        {
            id: 352,
            name: 'Salar'
        },
        {
            id: 291,
            name: 'Imagiro'
        },
        {
            id: 294,
            name: 'Hellmina'
        },
        {
            id: 293,
            name: 'Tylezia'
        },
        {
            id: 292,
            name: 'Orukam'
        },
        {
            id: 290,
            name: 'Talkasha'
        }
    ],
    'Dofus Retro.exe': [
        {
            id: 612,
            name: 'Boune'
        },
        {
            id: 650,
            name: 'Allisteria'
        },
        {
            id: 649,
            name: 'Fallanster'
        }
    ]
}

const MITM_MAP = [
    "dofusretro-co-production.ankama-games.com",
    "dofusretro-ga-boune.ankama-games.com",
    "dofusretro-ga-allisteria.ankama-games.com",
    "dofusretro-ga-fallanster.ankama-games.com",
    "dofus2-co-production.ankama-games.com",
    "wakfu-dispatcher.ankama-games.com",
    ...DOFUS_SERVERS.flatMap((server) => `dofus2-ga-${server}.ankama-games.com`),
    ...WAKFU_SERVERS.flatMap((server) => `wakfu-${server}.ankama-games.com`),
];

const ADDITIONAL_PROXIFIED_URLS = ["haapi.ankama.com", "pay.ankama.com"];

const DEFAULT_INIT_CONFIG = {
    lang: 'fr',
    master_index: 0,
    auto_update: true,
    auto_hide: true,
    auto_listen: true,
    open_startup: true,
    icons: Array(9).map((_, i) => `${(i + 1) * 10}_1.png`),
    avatars,
    core_start_pos: 'top-center',
    replay_mouse_wait: 'r',
    replay_keyboard_wait: 'r',
    random_click_rect_margin_x: 5,
    random_click_rect_margin_y: 2,
    replay_keyboard: true,
    frame_capture_enabled: false,
    fight_ready_all: true,
    fight_show_turn_time: true,
    fight_auto_turn_window: true,
    prevent_inactivity: true,
    auto_accept_exchange_request: true,
    auto_accept_exchange: false,
    auto_accept_group_invite: false,
    mitm_enabled: true,
    vmScripts: [],
    shortcuts: {},
    retroPath: `C:\\Users\\${os.userInfo().username}\\AppData\\Local\\Ankama\\Retro`,
    dofusPath: `C:\\Users\\${os.userInfo().username}\\AppData\\Local\\Ankama\\Dofus3`,
    retro_packetMappings: retroMappings
}

function getPropertyTypeValue(key, val, refObj = DEFAULT_INIT_CONFIG) {
    if (val == undefined || val == null) {
        if (typeof refObj[key] == "string") {
            return "";
        }
        else if (typeof refObj[key] == "number") {
            return 0;
        }
        return val;
    }
    else if (typeof refObj[key] == "object") {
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

function getSaveValue(key, val, refObj = DEFAULT_INIT_CONFIG) {
    if (typeof refObj[key] == "object") {
        try {
            return Buffer.from(JSON.stringify(val), "utf-8").toString("hex");
        }
        catch { return ""; }
    }
    return getPropertyTypeValue(key, val, refObj);
}

function readProperties(filePath, refObj = DEFAULT_INIT_CONFIG, encrypted = false, encryptKey = "") {
    var content = fs.readFileSync(filePath, 'utf-8');

    if (encrypted) {
        try {
            content = decryptFileSync(content, encryptKey);
        }
        catch (error) {
            console.error(error);
        }
    }

    const lines = content.split('\n');
    const properties = {};

    for (let line of lines) {
        line = line.trim();
        if (!line || line.startsWith('#') || line.startsWith('!')) continue;

        const delimiterIndex = line.indexOf('=');
        if (delimiterIndex === -1) continue;

        const key = line.substring(0, delimiterIndex).trim();
        const value = line.substring(delimiterIndex + 1).trim();

        properties[key] = getPropertyTypeValue(key, value, refObj);
    }

    return properties;
}


function Mut(max = 200_000) {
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
}

function encryptFileSync(inputBuffer, key) {
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
    const encryptedBuffer = Buffer.concat([
        cipher.update(inputBuffer),
        cipher.final()
    ]);

    return Buffer.concat([iv, encryptedBuffer]);
}

function decryptFileSync(fileBuffer, key) {
    const iv = fileBuffer.subarray(0, 16);
    const encryptedBuffer = fileBuffer.subarray(16);

    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);

    return Buffer.concat([
        decipher.update(encryptedBuffer),
        decipher.final()
    ]);
}

var initInstance = {};

function ConfigFile(
    initConfig = DEFAULT_INIT_CONFIG,
    settingsName = "cfg.properties") {

    const cfgKey = settingsName || "cfg.properties";

    if (!initInstance[cfgKey]) {
        let mut = Mut();
        let initFile = path.join(DEFAULT_PATH, settingsName || "cfg.properties");
        let initContent, emitter = new EventEmitter();

        function saveSync() {
            var content = Object.entries(initContent).map((entry) => `${entry[0]} = ${getSaveValue(...entry, initConfig)}`).join('\n');
            fs.writeFileSync(initFile, content);
            console.info(`settings filed saved....`);
        }

        this.save = async function () {
            let release, saveSize = 0;

            try {
                release = await mut.wait(cfgKey);

                var content = Object
                    .entries(initContent)
                    .map((entry) => `${entry[0]} = ${getSaveValue(...entry, initConfig)}`)
                    .join('\n');

                await fs.promises.writeFile(
                    initFile,
                    content,
                    "utf-8"
                );

                saveSize = content.length;
            }
            catch (error) {
                console.warn(`failed to save config`)
                console.error(error);
            }
            release?.();
        }

        if (!fs.existsSync(initFile)) {
            if (!fs.existsSync(path.dirname(initFile))) {
                fs.mkdirSync(path.dirname(initFile));
            }
            initContent = {
                ...initConfig
            }
            saveSync();
        }
        else {
            initContent = Object.assign(initConfig, readProperties(initFile, initConfig));
        }

        this.get = function (key) {
            return initContent[key];
        }

        this.set = function (key, value) {
            initContent[key] = value;
            let newVal = getPropertyTypeValue(key, value, initConfig);
            return this.save()
                .then(() =>
                    emitter.emit('update', key, newVal)
                );
        }

        this.json = function () {
            return !initContent ? null : JSON.stringify(initContent);
        }

        this.object = function () {
            return initContent;
        }

        this.events = emitter;

        initInstance[cfgKey] = Object.freeze(this);

        console.info(`init file loaded.`);
    }

    return initInstance[cfgKey];
}

Object.defineProperty(ConfigFile, "instance", {
    get: () => new ConfigFile(DEFAULT_INIT_CONFIG)
});

Object.defineProperty(ConfigFile, "defaults", {
    get: () => Object.freeze(DEFAULT_INIT_CONFIG)
});

Object.defineProperty(ConfigFile, "base_dir", {
    get: () => DEFAULT_PATH
});

Object.defineProperty(ConfigFile, "dofus_protocol_dir", {
    get: () => DOFUS3_PROTOCOL
});

Object.defineProperty(ConfigFile, "assets_dir", {
    get: () => ASSETS_PATH
})

Object.defineProperty(ConfigFile, "dofus_servers", {
    get: () => SERVERS_IDS
});

Object.defineProperty(ConfigFile, "dofus_version", {
    get: () => DOFUS3_VERSION
});

Object.defineProperty(ConfigFile, "proxified_urls", {
    get: () => ADDITIONAL_PROXIFIED_URLS
});

Object.defineProperty(ConfigFile, "mitm_map", {
    get: () => MITM_MAP
});


ConfigFile.getServerId = function (processName, serverName) {
    if (!SERVERS_IDS[processName]) {
        return null;
    }
    return SERVERS_IDS[processName].filter(e => e.name?.toLowerCase() == serverName?.toLowerCase())[0]?.id || null;
}

module.exports = process.env.appConfig = ConfigFile;