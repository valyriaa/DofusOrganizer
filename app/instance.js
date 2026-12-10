const { app, BrowserWindow, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const proc = require('child_process');
const Settings = require('./settings');
const Container = require('./container');
const ScriptVM = require('../core/vm');
const IngameProcess = require('../core/process');
const { getWindowPosition } = require('./windows');
const Localized = require('./utils/localizer');
const ProtoMessage = require('../core/net/proto');
const { assessVersion } = require('../core/net/mapping/dofus/versioned');
const notify = require('./utils/notify');

const MAX_BUBBLE_SIZE = 200;
const ICON_PATH = path.join(__dirname, "assets", "images", "logo", "icon.png");

const SCRIPT_PRELOADS_REG = /'use::(.+?)'/gmi;

const SCRIPT_ARG_REG = /'(.+?)=(.+)?'/gi;
const VALIDATE_EVAL = /_eval\((.+)?\)$/gi;

const MIN_SCRIPT_COOLDOWN = 5;


// support async expressions
// or allow assigning promises to args
function getArgEvalResult(expression) {
    const func = new Function(`return ${expression}`);
    try {
        return func.call();
    }
    catch { return null; }
}

function getArgValue(varValue) {
    if (varValue == undefined || varValue == null) {
        return null;
    }
    else if (varValue.toLowerCase() == "true" || varValue.toLowerCase() == "false") {
        return varValue.toLowerCase() == "true";
    }
    else if (varValue == "" || varValue.startsWith('"')) {
        const str = varValue.slice(1);
        return str.slice(0, str.length - 1);
    }
    else if (/\d+?/.test(varValue)) {
        return parseInt(varValue);
    }
    else if (varValue.startsWith('_eval(')) {
        if (!VALIDATE_EVAL.test(varValue)) {
            throw new Error(`invalid _eval expression ${varValue}`);
        }
        const expression = VALIDATE_EVAL.exec(varValue)[1];
        return getArgEvalResult(expression);
    }
    return null;
}

function getArgsObject(argsArr) {
    return JSON.stringify(
        argsArr.reduce(
            (a, b) => {
                let val = getArgValue(b.varValue);
                if (a[b.varName]) {
                    if (Array.isArray(a[b.varName])) {
                        a[b.varName].push(val);
                    }
                    else {
                        var ret = a[b.varName];
                        a[b.varName] = [ret, val];
                    }
                }
                else {
                    a[b.varName] = val;
                }
                return a;
            },
            {}
        )
    );
}

function getScript(name) {
    let source;
    let filePath = path.join(Settings.assets_dir, 'vmScripts', `${name}.js`);
    if (!fs.existsSync(filePath)) {
        const scripts = Settings.instance.get("vmScripts");
        const index = scripts.findIndex(sc => sc.sourceId == name);
        if (index < 0) {
            throw new Error(`could not find script 'name'`);
        }
        source = scripts[index].source;
    }
    else {
        source = fs.readFileSync(filePath, 'utf-8');
    }
    return { name, source };
}

function scriptWrapper(script, cooldown = MIN_SCRIPT_COOLDOWN) {
    return `
try {
  ${script}
  const cooldown = (attempts = ${cooldown}) => attempts > 0 && setTimeout(() => cooldown(attempts - 1), attempts * 100);
  cooldown();
}
catch(error) {
   Debug.warn("Unhandled error occured: ");
   Debug.error(error.message + " " + error.stack);
   __stop("unhandled_error");
}
`;
}

function prepareScriptForExecution(source, _args = [], isSub = false) {
    const seen = new Set();
    const preloads = [];
    const cron = [];
    const args = _args;

    for (const [, varName, varValue] of source.matchAll(SCRIPT_ARG_REG)) {
        args.push({ varName, varValue });
    }

    seen.clear();

    for (const [, name] of source.matchAll(SCRIPT_PRELOADS_REG)) {
        if (seen.has(name)) continue;
        seen.add(name);

        const script = getScript(name);

        if (!script) {
            throw new Error(`Preload script not found: '${name}'`);
        }

        for (const [, varName, varValue] of script.source.matchAll(SCRIPT_ARG_REG)) {
            args.push({ varName, varValue });
        }

        preloads.push(`
// --- preload: ${name} ---
(function() {
 ${script.source} 
})();
`);
    }

    let _source;
    if (isSub) {
        _source = scriptWrapper(preloads.join('\n')) +
            '\n' +
            scriptWrapper(source);
    } else {
        _source =
            'const __netStore = Net.getStore();\n' +
            `const _globals = { __server: __netStore.server };\n` +
            `const __args = Object.freeze(${getArgsObject(args)});\n` +
            `
if (!(_globals.__serverQueue = StaticCache.get(\`\${_globals.__server}_queue\`))) {
    StaticCache.set(\`\${_globals.__server}_queue\`, _globals.__serverQueue = new Queue([]));
    _globals.__serverQueue.enableHistory(e => e);
}
Debug.info(\`[\${_globals.__server}] Server queue ready: \${_globals.__serverQueue.count}\`);
` +
            scriptWrapper(preloads.join('\n')) +
            '\n' +
            scriptWrapper(source);
    }

    return { source: _source, cron, args }
}

function repositionWindow(win, positionSetting) {
    if (!win) return;

    const [px, py] = getWindowPosition(
        screen,
        win.getBounds().width,
        win.getBounds().height,
        positionSetting
    );

    win.setPosition(Math.round(px), Math.round(py));
}

function getExecutionContext(teamContainer, context, scriptData) {
    const { id, type } = context || {};

    const scripts = Settings.instance.get("vmScripts");
    const index = scripts.findIndex(sc => sc.sourceId == scriptData.name);

    if (index < 0 || !scripts[index]) {
        throw new Error("script not found.")
    }
    else if (!scripts[index].source || scripts[index].source.replace(/\s+?/gm, '') == '') {
        throw new Error("script is empty.")
    }

    const contexts = teamContainer.vmContexts.filter(ctx => ctx.process != undefined);
    const targetContext = contexts.filter(ctx => ctx.process.id == id && ctx.client?.type == type)[0];

    if (!targetContext) {
        throw new Error("context not found or was destroyed.");
    }

    const script = scripts[index];

    return { context: targetContext, script };
}

const instances = new Map();

function setWindowsInstance(windows, instance) {
    for (let window of Object.values(windows)) {
        instances.set(window.id, instance);
    }
}

function getInstanceByWindowId(windowId) {
    return !windowId ? null : instances.get(windowId);
}

function createGameInstance(processName, Windows) {

    function clickable(_ev, shouldEnableClicks) {
        Windows.main && Windows.main.setIgnoreMouseEvents(!shouldEnableClicks, { forward: true });
    }

    function closeApp() {
        const choice = dialog.showMessageBoxSync(Windows.main, {
            type: 'question',
            buttons: [Localized('button_yes'), Localized('button_no')],
            defaultId: 1,
            cancelId: 1,
            icon: ICON_PATH,
            title: Localized('quit_title'),
            message: Localized('app_close_question'),
            detail: Localized('app_close_details')
        });
        if (choice === 0) {
            // fix
            teamContainer.exit().finally(() => app.exit());
        }
    }

    function selectExportFolder() {
        return dialog
            .showOpenDialog(Windows.hintCropper, {
                title: Localized('select_export_folder'),
                properties: ['openDirectory']
            })
            .then(result => result.canceled ? null : result.filePaths[0])
    }


    function selectVmExportFolder(_, exportData) {
        return dialog
            .showOpenDialog(Windows.vmWindow, {
                title: Localized('select_export_folder'),
                properties: ['openDirectory']
            })
            .then(async result => {
                const exportPath = result.canceled ? null : result.filePaths[0];
                if (!exportPath) {
                    return;
                }
                const finalPath = path.join(exportPath, 'network.json');
                try {
                    await fs.promises.writeFile(finalPath, JSON.stringify(exportData));
                    notify("info", `saved at ${finalPath}`);
                }
                catch {
                    notify("error", "failed to save network.json");
                }
            })
    }

    async function exportCrop(_, folderPath, fileName, selection) {
        const finalPath = path.join(folderPath, `${fileName}.png`);
        if (fs.existsSync(finalPath)) {
            const result = await dialog.showMessageBox(Windows.hintCropper, {
                type: "warning",
                title: Localized(`crop_export_exists`, fileName),
                message: Localized("replace_export_file_question"),
                buttons: ["Oui", "Non"],
                defaultId: 0,
                cancelId: 0
            });
            if (result.response == 1) {
                return;
            }
        }
        const { base64, rect, from } = selection;
        await Promise.all([
            fs.promises.writeFile(finalPath, Buffer.from(base64, 'base64')),
            fs.promises.writeFile(`${finalPath}.r`, JSON.stringify({ rect, from }))
        ]);
        await dialog.showMessageBox(Windows.hintCropper, {
            type: "info",
            detail: Localized(`export_file_saved`, fileName),
            buttons: ["Ok"],
            defaultId: 0,
            cancelId: 0
        });
    }

    async function replaceHints(_, id, selection) {
        const lang = Settings.instance.get('lang');
        const { base64, rect, from } = selection;
        const { originalWidth, originalHeight } = from;

        const targetFileName = `${id}_${lang}.png`;
        const targetLangDir = path.join(Settings.base_dir, lang, `${originalWidth}x${originalHeight}`);
        const targetFilePath = path.join(targetLangDir, targetFileName);

        try {
            if (!fs.existsSync(targetLangDir)) {
                await fs.promises.mkdir(targetLangDir, { recursive: true });
            }
            await Promise.all([
                fs.promises.writeFile(targetFilePath, Buffer.from(base64, 'base64')),
                fs.promises.writeFile(`${targetFilePath}.r`, JSON.stringify({ rect, from }))
            ])
            await dialog.showMessageBox(Windows.hintCropper, {
                type: "info",
                detail: Localized(`export_file_saved`, targetFileName),
                buttons: ["Ok"],
                defaultId: 0,
                cancelId: 0
            });
        }
        catch (error) {
            await dialog.showMessageBox(Windows.hintCropper, {
                type: "error",
                detail: Localized(`export_file_save_error`, targetFileName),
                buttons: ["Ok"],
                defaultId: 0,
                cancelId: 0
            });
        }
    }

    function showSettings(event) {
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!win || win != Windows.main) return;
        Windows.settings.show();
    }

    function showVm(event) {
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!win || win != Windows.main) return;
        Windows.vmWindow.show();
    }

    function updateSettings(_, key, val) {
        if (key == 'core_start_pos' && Settings.instance.get(key) != val) {
            repositionWindow(Windows.main, val);
        }
        return Settings.instance.set(key, val);
    }

    function hideSettings() {
        return Windows.settings.hide();
    }

    function hideVm() {
        return Windows.vmWindow.hide();
    }

    function processExecute(_, tabId, task, ...args) {
        return teamContainer.process(tabId, task, ...args);
    }

    function syncPlay(_, syncronized = true) {
        return teamContainer.sync(syncronized);
    }

    function processFrame(_, processId) {
        return teamContainer.processFrame(processId);
    }

    function hideCropper() {
        return Windows.hintCropper.hide();
    }

    function vmContexts() {
        const avatars = Settings.instance.get("avatars");
        const contexts = !teamContainer ? [] : teamContainer.vmContexts.filter(ctx => ctx.process != undefined);
        return contexts
            .map((ctx) => {
                const { id, pid, index } = ctx.process;
                const { type, server } = ctx.client;
                const { instances, hash } = ctx;
                return { id, pid, hash, type, index, server: server || "?", avatar: avatars[index] || avatars[0], instances };
            });
    }

    function vmDelete(_, sourceId) {
        let scripts = Settings.instance.get("vmScripts");
        let index;
        if (!scripts || (index = scripts.findIndex(sc => sc.sourceId == sourceId)) < 0) {
            return;
        }
        const script = scripts[index];
        const tsource = { name: sourceId, source: script.source };
        for (let ctx of teamContainer.vmContexts) {
            try {
                const exec = getExecutionContext(teamContainer, ctx, tsource);
                if (exec.context.instances.includes(sourceId)) {
                    throw new Error(`script '${sourceId}' is running on process '${exec.context.process.pid}'`);
                }
            } catch { }
        }
        scripts.splice(index, 1);
        ScriptVM.clearCache(sourceId);
        return Settings.instance.set("vmScripts", scripts);
    }

    function runVm(_, scriptData, context) {

        const exec = getExecutionContext(teamContainer, context, scriptData);

        if (exec.context.instances.includes(scriptData.name)) {
            throw new Error(`script '${scriptData.name}' is running on process '${exec.context.process.pid}'`);
        }

        const runData = prepareScriptForExecution(exec.script.source);

        exec.context.load(runData.source, scriptData.name);

        if (runData.cron[0]) {
            teamContainer.addCron(exec.context, runData.cron[0]);
        }
        return exec.context.instances.includes(scriptData.name);
    }

    function stopVm(_, scriptData, context) {
        const exec = getExecutionContext(teamContainer, context, scriptData);
        if (!exec.context.instances.includes(scriptData.name)) {
            return;
        }
        return exec.context.stopScript(scriptData.name, "cancelled");
    }

    function stopContexts(_, contexts) {
        return teamContainer.stopContexts(contexts);
    }

    function safeSetSize(size) {
        try {
            const height = Windows.main.getBounds().height;
            Windows.main.setSize(size, height);
        }
        catch (error) {
            console.error(error);
        }
    }

    function onVmPacketListenToggle(_, enabled) {
        teamContainer.toggleSniffer = enabled;
    }

    function assetExports(versionData) {
        const { version } = versionData;

        // check version

        switch (instance?.gameId) {
            case 1:
                if (!teamContainer.executablePathExists) {
                    console.warn('dofus path does not exists or was not set.');
                    return;
                }

                const mappingVersionStatus = assessVersion({
                    protocolRoot: Settings.dofus_protocol_dir,
                    runtimeVersion: Settings.dofus_version,
                    settingsVersion: Settings.instance.get('current_dofus_version')
                });

                if (mappingVersionStatus.verified && fs.existsSync(Settings.dofus_protocol_dir)) {
                    console.warn('no need to updated.');
                    return;
                }

                dialog
                    .showMessageBox(Windows.main, {
                        type: "warning",
                        title: Localized(`mapping_update`, 'dofus3'),
                        message: Localized("mapping_update_message", 'dofus3'),
                        buttons: ["Yes", "No"],
                        defaultId: 0,
                        cancelId: 0
                    })
                    .then(result => {
                        if (result.response == 1) {
                            return;
                        }

                        let _proc;

                        async function exportProtocol() {
                            try {

                                const unityVersion = await teamContainer.exportDofusProtocol(Settings.dofus_protocol_dir);

                                ProtoMessage.createRealms(Settings.dofus_protocol_dir);

                                await Promise.all([
                                    Settings.instance.set('current_dofus_version', Settings.dofus_version),
                                    Settings.instance.set('current_dofus_unity_version', unityVersion)
                                ]);

                                notify("info", `exported and saved to ${Settings.dofus_protocol_dir}`)
                            }
                            catch (error) {
                                console.warn(`failed to export dofus protocol.`);
                                console.error(error);

                                notify("error", `failed to update/export`)
                            }
                            finally {
                                process.kill(_proc.pid);
                            }
                        }

                        teamContainer.once('new-process', () => setTimeout(exportProtocol, 1000));

                        _proc = proc.spawn(teamContainer.gamePath);

                    });
                break;
        }
    }

    const processId = IngameProcess.getGameId(processName) == 101 ? "Dofus_retro" : "Dofus";
    const gameId = IngameProcess.getGameId(processName);
    const teamContainer = new Container(Windows, processId, processName);

    teamContainer.on('new-process', function () {
        const size = teamContainer.processes * MAX_BUBBLE_SIZE + MAX_BUBBLE_SIZE;
        safeSetSize(size);
    });

    teamContainer.on('remove-process', function () {
        const size = teamContainer.processes == 0 ? MAX_BUBBLE_SIZE : (teamContainer.processes * MAX_BUBBLE_SIZE + MAX_BUBBLE_SIZE);
        safeSetSize(size);
    });

    const instance = {
        processName,
        gameId,
        processId,
        teamContainer,
        Windows,
        clickable,
        onVmPacketListenToggle,
        closeApp,
        selectExportFolder,
        selectVmExportFolder,
        exportCrop,
        replaceHints,
        showVm,
        showSettings,
        hideCropper,
        hideSettings,
        hideVm,
        processExecute,
        syncPlay,
        processFrame,
        vmContexts,
        vmDelete,
        runVm,
        stopVm,
        stopContexts,
        updateSettings,
        assetExports
    }

    setWindowsInstance(Windows, instance);

    return instance;
}


createGameInstance.getInstance = getInstanceByWindowId;

module.exports = createGameInstance;
