const path = require('path');
const fs = require('fs');
const Module = require('module');
const originalLoad = Module._load;

if (!process.env.IID) {
    process.env.IID = "default";
}

process.resourcesPath = process.resourcesPath || process.env.resourcesPath;

const isPackaged = process.isPackaged = (() => {
    const main = process.mainModule || require.main;
    return (main && (
        main.filename.includes('app.asar') ||
        main.filename.includes('resources\\app')
    ))
})();


Module._load = function (request, parent, isMain) {
    if (request.endsWith('.node') && isPackaged) {
        const newPath = path.join(process.resourcesPath, "app.asar.unpacked", path.basename(request));
        return originalLoad.apply(this, [newPath, parent, isMain]);
    }
    return originalLoad.apply(this, arguments);
};

const { app, ipcMain, dialog, Tray, Menu, BrowserWindow } = require('electron');
const Settings = require('./settings');
const CreateWindows = require('./windows');
const CreateProcessInstance = require('./instance');
const https = require('https');
const http = require('http');
const { exec } = require("child_process");
const Localized = require('./utils/localizer');
const notify = require('./utils/notify');
const createIpcHandler = require('./utils/handler');
const agentic = require('../agents/server');
const { bootMapAssets, getMapAssets } = require('../agents/core/map-assets');
const { bootRetroMapAssets, getRetroMapAssets, defaultDirectories: retroMapAssetDirectories } = require('../agents/core/retro-map-assets');
const { createMapExtractionService } = require('./map-extraction');

const DEFAULT_API = "https://organizer-dofus.com/version";

const processMap = {
    0: ["Dofus Retro.exe", "Dofus.exe"],
    1: ["Dofus Retro.exe"],
    2: ["Dofus.exe"],
};

function getGameId(processName) {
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

function isProcessRunning(exeName) {
    return new Promise((resolve, reject) => {
        exec(`tasklist /FI "IMAGENAME eq ${exeName}"`, (err, stdout) => {
            if (err) return reject(err);
            const isRunning = stdout.toLowerCase().includes(exeName.toLowerCase());
            resolve(isRunning);
        });
    });
}

function fetchVersionData(targetUrl = DEFAULT_API, maxRedirects = 5) {
    return new Promise((resolve) => {
        if (maxRedirects <= 0) {
            console.error('Too many redirects');
            return resolve(null);
        }
        const net = targetUrl.includes('https://') ? https : http;
        net.get(targetUrl, (res) => {
            if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
                const redirectUrl = res.headers.location;
                resolve(fetchVersionData(redirectUrl, maxRedirects - 1));
                return;
            }

            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                try {
                    resolve(JSON.parse(data));
                } catch (err) {
                    console.error('Failed to parse version data:', err.message);
                    resolve(null);
                }
            });

        }).on('error', (err) => {
            console.error('Request Error:', err.message);
            resolve(null);
        });
    });
}

if (!process.env.LISTEN_PORT) {
    const gotLock = app.requestSingleInstanceLock();

    if (!gotLock) {
        app.quit();
        return;
    }

    if (process.platform === 'win32') {
        let isEnabled = Settings.instance.get('open_startup');
        app.setLoginItemSettings({
            openAtLogin: isEnabled,
            path: process.execPath,
            args: []
        });
        console.log(isEnabled ? 'added to startup.' : 'removed from startup.');
    }

    app.whenReady().then(async () => {
        const versionData = await fetchVersionData();

        var launchType;
        if ((launchType = process.env.LAUNCH_TYPE) == undefined) {
            const { response } = await dialog.showMessageBox({
                type: 'question',
                buttons: ['All', 'Retro', 'Unity'],
                message: 'Choose game?'
            });
            launchType = response;
        }

        const selectedProcesses = processMap[launchType] || processMap[0];

        const results = await Promise.all(
            selectedProcesses.map(p => isProcessRunning(p))
        );

        const instances = [];

        if (results.some(Boolean)) {
            await notify("warning", Localized("dofus_running"));
            return app.exit();
        }

        ipcMain.handle('version-data', () => versionData);

        for (let processName of selectedProcesses) {
            const gameId = getGameId(processName);
            const windows = CreateWindows(processName, gameId);
            const instance = CreateProcessInstance(processName, windows);
            instance.assetExports(versionData);
            instances.push(instance);
        }

        createIpcHandler(CreateProcessInstance.getInstance);

        const unityMapDirectories = [
            // process.env.ORGANIZER_MAPS_DIR,
            path.join(__dirname, "..", "agents", "maps_out"),
            ...(app.isPackaged ? [path.join(Settings.base_dir, 'maps_out')] : [path.join(__dirname, '../agents/maps_out'), path.join(Settings.base_dir, 'maps_out')]),
            process.resourcesPath && path.join(process.resourcesPath, 'app', 'agent-knowledge', 'maps_out')
        ];
        const mapAssets = bootMapAssets(unityMapDirectories);
        const retroMapAssets = getRetroMapAssets();
        const mapExtraction = createMapExtractionService({
            settings: Settings.instance,
            userDataDir: Settings.base_dir,
            appDir: __dirname,
            resourcesPath: process.resourcesPath,
            packaged: app.isPackaged,
            onRefreshAssets(gameId, outputDirectory) {
                if (gameId === 1) bootMapAssets([outputDirectory, ...unityMapDirectories]);
                else bootRetroMapAssets([outputDirectory, ...retroMapAssetDirectories()]);
            }
        });

        ipcMain.handle('map-extraction-status', (_event, gameId) => mapExtraction.inspect(Number(gameId)));
        ipcMain.handle('map-extraction-confirm', async (event, rawGameId) => {
            const gameId = Number(rawGameId);
            const status = mapExtraction.inspect(gameId);
            if (!status.mapsAvailable) return true;
            const gameName = gameId === 1 ? 'Unity' : 'Retro';
            const result = await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender), {
                type: 'warning',
                title: `${gameName} maps already extracted`,
                message: `${status.outputMapCount} ${gameName} map files already exist. Re-extract them?`,
                detail: `Output: ${status.outputDirectory}\nExisting files are preserved if the extractor finds conflicting map data.`,
                buttons: ['Cancel', 'Re-extract'], defaultId: 0, cancelId: 0
            });
            return result.response === 1;
        });
        ipcMain.handle('map-extraction-run', (event, gameId) => mapExtraction.run(Number(gameId), progress => {
            if (!event.sender.isDestroyed()) event.sender.send('map-extraction-progress', progress);
        }));

        console.info(`[MAP] shared map directory ${mapAssets.ready ? 'ready' : 'unavailable'} (${mapAssets.directory || 'not configured'}; direct mapId lookup, parsed maps cached on demand)`);

        const agentOptions = {
            instances,
            token: process.env.ORGANIZER_MCP_TOKEN || 'd2acbb1e-0050-47f8-b81c-67652d5c47fe',
            protocolRoots: {
                original: path.join(Settings.assets_dir, 'proto'),
                obfuscated: Settings.dofus_protocol_dir,
                bundledKnowledgeRoot: app.isPackaged ? path.join(__dirname, 'agent-knowledge') : path.join(__dirname, '../agents'),
                knowledgeRoot: process.env.ORGANIZER_MCP_KNOWLEDGE_DIR
            }
        };

        const mcp = await agentic.startServer(agentOptions);

        const address = mcp.address();

        app.once('will-quit', () => mcp.close());

        console.info(`[MCP] listening on ${address.address}:${address.port} (/mcp)`);

        const hasMapJson = directory => {
            try { return fs.readdirSync(directory, { withFileTypes: true }).some(entry => entry.isFile() && /^\d+\.json$/i.test(entry.name)); }
            catch { return false; }
        };
        for (const gameId of [...new Set(instances.map(instance => instance.gameId).filter(id => id === 1 || id === 101))]) {
            const store = gameId === 1 ? getMapAssets().status() : retroMapAssets.status();
            const extractionStatus = mapExtraction.inspect(gameId);
            if (hasMapJson(store.directory) || extractionStatus.mapsAvailable) continue;
            const target = instances.find(instance => instance.gameId === gameId);
            if (!target) continue;
            const gameName = gameId === 1 ? 'Unity' : 'Retro';
            if (!extractionStatus.sourceExists) {
                const choice = await dialog.showMessageBox(target.Windows.main, {
                    type: 'warning',
                    title: `${gameName} map data not found`,
                    message: `Could not find ${gameName} map source data.`,
                    detail: `Expected: ${extractionStatus.sourceDirectory || `set ${extractionStatus.settingKey} in Settings > Game`}. Update the game path in Settings > Game and retry extraction.`,
                    buttons: ['Open Settings', 'Later'], defaultId: 0, cancelId: 1
                });
                if (choice.response === 0) target.Windows.settings.show();
                continue;
            }
            const choice = await dialog.showMessageBox(target.Windows.main, {
                type: 'question',
                title: `${gameName} map assets are missing`,
                message: `No extracted ${gameName} maps_out were found. Extract them now?`,
                detail: `Source: ${extractionStatus.sourceDirectory}\nOutput: ${extractionStatus.outputDirectory}`,
                buttons: ['Extract now', 'Later'], defaultId: 0, cancelId: 1
            });
            if (choice.response === 0) {
                target.Windows.settings.show();
                await mapExtraction.run(gameId, progress => {
                    if (!target.Windows.settings.isDestroyed()) target.Windows.settings.webContents.send('map-extraction-progress', progress);
                });
            }
        }

        const traycontextMenu = Menu.buildFromTemplate([
            {
                label: 'Show', type: 'normal', click: async (menuItem, window, e) => {
                    // show/hide windows
                }
            },
            {
                label: 'Quitter', type: 'normal', click: (menuItem, window, e) => {
                    app.quit();
                }
            },
        ]);

        const tray = new Tray(path.join(__dirname, 'assets', 'images', 'icon.ico'));
        tray.setContextMenu(traycontextMenu)
    });
}
