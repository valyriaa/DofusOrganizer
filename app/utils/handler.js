const proc = require('child_process');
const Settings = require('../settings');
const { BrowserWindow, ipcMain } = require('electron');
const Localized = require('./localizer');
const notify = require('./notify');

module.exports = function handleIpc(getInstance) {

    ipcMain?.handle('get-settings', () => Settings.instance.json());

    ipcMain?.handle('get-local', () => Localized.Lang[Settings.instance.get('lang')] ?? {});

    ipcMain?.handle('move-window', (event, dx, dy) => {
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!win) return;
        const bounds = win.getBounds();
        win.setBounds({
            x: bounds.x + dx,
            y: bounds.y + dy,
            width: bounds.width,
            height: bounds.height
        });
    });

    ipcMain?.handle('notify', (_, type, message) => notify(type, message));

    ipcMain?.handle('open-external-url', (_, url) => {
        const openUrl = process.platform === 'win32'
            ? `start ${url}`
            : process.platform === 'darwin'
                ? `open ${url}`
                : `xdg-open ${url}`;

        return new Promise((resolve) => proc.exec(openUrl, resolve));
    });

    ipcMain?.handle('vm-scripts', () => Settings.instance.get("vmScripts") || []);

    ipcMain?.handle('vm-save', (_, sourceId, source) => {
        let scripts = Settings.instance.get("vmScripts");
        if (!scripts) {
            scripts = [];
        }

        let index = scripts.findIndex(sc => sc.sourceId == sourceId);

        let script = scripts[index] || {};
        script.sourceId = sourceId;
        script.source = source;

        if (index > -1) scripts[index] = script;
        else scripts.push(script);

        return Settings.instance.set("vmScripts", scripts);
    });

    function getTargetClient(eventName, ev) {
        const window = BrowserWindow.fromWebContents(ev.sender);
        const client = getInstance(window?.id);
        if (!client) {
            console.warn(`client was not found to handle ${eventName}`);
            return;
        }
        return client;
    }

    function onWindowAction(eventName, cb) {
        return ipcMain?.on(eventName, (_ev, ...args) => {
            const client = getTargetClient(eventName, _ev);
            if (!client) return;
            const action = cb(client);
            return action(_ev, ...args);
        });
    }

    function handleWindowAction(eventName, cb) {
        return ipcMain?.handle(eventName, (_ev, ...args) => {
            const client = getTargetClient(eventName, _ev);
            if (!client) return;
            const action = cb(client);
            return action(_ev, ...args);
        });
    }

    onWindowAction('clickable-area', client => client.clickable);
    onWindowAction('on-vm-packet-active', client => client.onVmPacketListenToggle);
    handleWindowAction('on-vm-packet-export', client => client.selectVmExportFolder);
    handleWindowAction('close-app', client => client.closeApp);
    handleWindowAction('replace_hint', client => client.replaceHints);
    handleWindowAction('show-settings', client => client.showSettings);
    handleWindowAction('show-vm', client => client.showVm);
    handleWindowAction('update-settings', client => client.updateSettings);
    handleWindowAction('hide-settings', client => client.hideSettings);
    handleWindowAction('hide-vm', client => client.hideVm);
    handleWindowAction('process-execute', client => client.processExecute);
    handleWindowAction('sync-play', client => client.syncPlay);
    handleWindowAction('process-frame', client => client.processFrame);
    handleWindowAction('vm-contexts', client => client.vmContexts);
    handleWindowAction('vm-delete', client => client.vmDelete);
    handleWindowAction('vm-run', client => client.runVm);
    handleWindowAction('vm-stop', client => client.stopVm);
    handleWindowAction('ctx-stop', client => client.stopContexts);

}