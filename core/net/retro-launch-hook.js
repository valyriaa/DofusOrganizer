module.exports = function createRetroLaunchHook(port) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('A valid CDP port is required for the Retro launcher hook.');
    }

    return `
const remoteDebuggingArg = '--remote-debugging-port=${port}';

function readWideString(pointer) {
    try { return pointer.isNull() ? '' : pointer.readUtf16String(); }
    catch (_) { return ''; }
}

function patchArguments(args, applicationIndex, commandLineIndex, apiName, includeApplicationWhenEmpty = true) {
    const application = readWideString(args[applicationIndex]);
    const commandLine = readWideString(args[commandLineIndex]);
    if (!/dofus retro\\.exe/i.test(application + ' ' + commandLine)) return;

    const existingFlag = /(^|\\s)--remote-debugging-port(?:=\\S+|\\s+\\S+)?/i;
    const updated = existingFlag.test(commandLine)
        ? commandLine.replace(existingFlag, (_, prefix) => prefix + remoteDebuggingArg)
        : (commandLine.trim() || (includeApplicationWhenEmpty && application ? '"' + application + '"' : '')) + ' ' + remoteDebuggingArg;

    this.retroCommandLine = Memory.allocUtf16String(updated.trim());
    args[commandLineIndex] = this.retroCommandLine;
    send({ event: 'retro_cdp_argument_added', api: apiName });
}

function hook(moduleName, exportName, applicationIndex, commandLineIndex, includeApplicationWhenEmpty = true) {
    const modules = Process.enumerateModules();
    const module = modules.find(item => item.name.toLowerCase() === moduleName.toLowerCase());
    const address = module && module.findExportByName(exportName);
    if (!address) return false;
    Interceptor.attach(address, {
        onEnter(args) { patchArguments.call(this, args, applicationIndex, commandLineIndex, exportName, includeApplicationWhenEmpty); }
    });
    return true;
}

const installed = [
    hook('KERNELBASE.dll', 'CreateProcessW', 0, 1),
    hook('KERNELBASE.dll', 'CreateProcessInternalW', 1, 2),
    hook('ADVAPI32.dll', 'CreateProcessAsUserW', 1, 2),
    hook('ADVAPI32.dll', 'CreateProcessWithTokenW', 2, 3),
    hook('ADVAPI32.dll', 'CreateProcessWithLogonW', 4, 5),
    hook('SHELL32.dll', 'ShellExecuteW', 2, 3, false)
].filter(Boolean).length;
send({ event: 'retro_cdp_launch_hook_ready', installed });
`;
};
