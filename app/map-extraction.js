'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const UNITY = 1;
const RETRO = 101;
const UNITYPY_VERSION = '1.25.4';

function isDirectory(directory) {
    if (!directory) return false;
    try { return fs.statSync(directory).isDirectory(); }
    catch (error) { if (['ENOENT', 'ENOTDIR'].includes(error.code)) return false; throw error; }
}

function jsonMapCount(directory) {
    if (!isDirectory(directory)) return 0;
    try { return fs.readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isFile() && /^\d+\.json$/i.test(entry.name)).length; }
    catch { return 0; }
}

function runProcess(command, args, options = {}) {
    return new Promise((resolve, reject) => {
        let child;
        try {
            child = (options.spawnProcess || spawn)(command, args, {
                cwd: options.cwd,
                env: options.env || process.env,
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'pipe']
            });
        } catch (error) { reject(error); return; }

        let stdout = '', stderr = '';
        const consume = (stream, kind) => {
            let pending = '';
            stream.on('data', chunk => {
                const text = String(chunk);
                if (kind === 'stdout') stdout += text;
                else stderr += text;
                pending += text;
                const lines = pending.split(/\r?\n/);
                pending = lines.pop() || '';
                for (const line of lines) if (line) options.onLine?.(line, kind);
            });
            stream.on('end', () => { if (pending) options.onLine?.(pending, kind); });
        };
        consume(child.stdout, 'stdout');
        consume(child.stderr, 'stderr');
        child.once('error', reject);
        child.once('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
    });
}

function createMapExtractionService({ settings, userDataDir, homeDirectory, appDir, resourcesPath, packaged = false, spawnProcess, onRefreshAssets = () => {} } = {}) {
    if (!settings || typeof settings.get !== 'function') throw new Error('Settings instance is required.');
    const jobs = new Map();
    const latestProgress = new Map();
    const home = homeDirectory || os.homedir();
    const userData = userDataDir || settings.base_dir;
    if (!userData) throw new Error('Organizer user-data directory is required for map extraction.');
    const sourceInfo = gameId => {
        const settingKey = gameId === UNITY ? 'dofusPath' : gameId === RETRO ? 'retroPath' : null;
        if (!settingKey) throw new Error(`Unsupported map extraction game ID: ${gameId}`);
        const gameRoot = String(settings.get(settingKey) || '').trim();
        if (!gameRoot) return { settingKey, gameRoot: '', sourceDirectory: '' };
        const root = path.resolve(gameRoot);
        const sourceDirectory = gameId === UNITY
            ? path.join(root, 'Dofus_Data', 'StreamingAssets', 'Content', 'Map', 'Data')
            : path.join(root, 'resources', 'app', 'retroclient', 'data', 'maps');
        return { settingKey, gameRoot: root, sourceDirectory };
    };
    const outputDirectory = gameId => gameId === UNITY
        ? path.join(userData, 'maps_out')
        : path.join(home, '.dofus-organizer', 'retro', 'maps_out');

    function extractorPaths(gameId) {
        const root = packaged
            ? path.join(resourcesPath || process.resourcesPath || '', 'app', 'agent-knowledge', 'map-extractors')
            : path.join(appDir || __dirname, '..', 'agents', 'diagnostics');
        if (gameId === UNITY) {
            const folder = packaged ? path.join(root, 'unity') : path.join(root, 'il2cpp-map');
            return { script: path.join(folder, 'extract_maps.py'), requirements: path.join(folder, 'requirements.txt') };
        }
        const folder = path.join(root, 'retro');
        const mapDefDir = path.join(folder, 'StarLoco-Game', 'scripts', 'data');
        const mapDefIndexCandidates = [
            path.join(folder, 'mapdef-index.json'),
            packaged && path.join(resourcesPath || process.resourcesPath || '', 'agents', 'mapdef-index.json')
        ].filter(Boolean);
        return {
            script: path.join(folder, 'extractor_cli.js'),
            mapDefDir: isDirectory(mapDefDir) ? mapDefDir : null,
            mapDefIndex: mapDefIndexCandidates.find(candidate => fs.existsSync(candidate)) || null
        };
    }

    function inspect(gameId) {
        const source = sourceInfo(gameId);
        const output = outputDirectory(gameId);
        const outputMapCount = jsonMapCount(output);
        return {
            gameId,
            settingKey: source.settingKey,
            gameRoot: source.gameRoot,
            sourceDirectory: source.sourceDirectory,
            sourceExists: isDirectory(source.sourceDirectory),
            outputDirectory: output,
            outputExists: isDirectory(output),
            outputMapCount,
            mapsAvailable: outputMapCount > 0,
            running: jobs.has(gameId),
            progress: latestProgress.get(gameId) || null,
            extractorAvailable: fs.existsSync(extractorPaths(gameId).script)
        };
    }

    function emit(onProgress, gameId, update) {
        const progress = { gameId, observedAt: Date.now(), ...update };
        latestProgress.set(gameId, progress);
        onProgress?.(progress);
    }

    function forwardLine(onProgress, gameId, line, stream) {
        const prefix = line.startsWith('PROGRESS ') ? 'PROGRESS ' : line.startsWith('SUMMARY ') ? 'SUMMARY ' : null;
        if (prefix) {
            try { emit(onProgress, gameId, { status: 'running', ...JSON.parse(line.slice(prefix.length)) }); return; }
            catch { }
        }
        emit(onProgress, gameId, { status: 'running', phase: 'extract', stream, message: line.slice(0, 1000) });
    }

    async function findPython(onProgress) {
        const candidates = process.platform === 'win32'
            ? [{ command: 'py', prefix: ['-3'] }, { command: 'python', prefix: [] }]
            : [{ command: 'python3', prefix: [] }, { command: 'python', prefix: [] }];
        for (const candidate of candidates) {
            try {
                const result = await runProcess(candidate.command, [...candidate.prefix, '--version'], {
                    spawnProcess,
                    onLine: line => emit(onProgress, UNITY, { status: 'running', phase: 'tools', message: line })
                });
                if (result.code === 0) return candidate;
            } catch { }
        }
        return null;
    }

    function venvPythonPath(venv) {
        return process.platform === 'win32'
            ? path.join(venv, 'Scripts', 'python.exe')
            : path.join(venv, 'bin', 'python');
    }

    async function ensureUnityPython(onProgress) {
        const paths = extractorPaths(UNITY);
        if (!fs.existsSync(paths.requirements)) throw new Error(`Unity extractor requirements are missing: ${paths.requirements}`);
        const venv = path.join(userData, 'tools', 'unity-map-extractor');
        const venvPython = venvPythonPath(venv);
        if (!fs.existsSync(venvPython)) {
            const systemPython = await findPython(onProgress);
            if (!systemPython) return { status: 'missing_tool', tool: 'Python 3', message: 'Install Python 3 and ensure `py -3` or `python` is available, then retry.' };
            emit(onProgress, UNITY, { status: 'running', phase: 'install', message: 'Creating an isolated Unity extractor environment.' });
            fs.mkdirSync(path.dirname(venv), { recursive: true });
            const created = await runProcess(systemPython.command, [...systemPython.prefix, '-m', 'venv', venv], {
                spawnProcess,
                onLine: line => emit(onProgress, UNITY, { status: 'running', phase: 'install', message: line })
            });
            if (created.code !== 0 || !fs.existsSync(venvPython)) throw new Error(`Could not create the Unity extraction environment. ${created.stderr.trim()}`);
        }
        const probe = await runProcess(venvPython, ['-c', 'import UnityPy'], { spawnProcess });
        if (probe.code !== 0) {
            emit(onProgress, UNITY, { status: 'running', phase: 'install', message: `Installing UnityPy ${UNITYPY_VERSION}.` });
            const installed = await runProcess(venvPython, ['-m', 'pip', 'install', '--disable-pip-version-check', '-r', paths.requirements], {
                spawnProcess,
                onLine: (line, stream) => emit(onProgress, UNITY, { status: 'running', phase: 'install', stream, message: line.slice(0, 1000) })
            });
            if (installed.code !== 0) throw new Error(`UnityPy installation failed. ${installed.stderr.trim()}`);
        }
        return { status: 'ready', python: venvPython };
    }

    async function run(gameId, onProgress) {
        if (![UNITY, RETRO].includes(gameId)) throw new Error('Map extraction supports Unity (1) and Retro (101).');
        if (jobs.has(gameId)) return { status: 'already_running', gameId };
        const job = (async () => {
            const status = inspect(gameId);
            emit(onProgress, gameId, { status: 'running', phase: 'checking', current: 0, total: 0, sourceDirectory: status.sourceDirectory, outputDirectory: status.outputDirectory });
            if (!status.sourceExists) return { status: 'missing_source', gameId, settingKey: status.settingKey, sourceDirectory: status.sourceDirectory };
            if (!status.extractorAvailable) throw new Error(`Map extractor is missing for game ${gameId}. Rebuild the Organizer package.`);
            fs.mkdirSync(status.outputDirectory, { recursive: true });
            const tools = gameId === UNITY ? await ensureUnityPython(onProgress) : { status: 'ready' };
            if (tools.status !== 'ready') return { ...tools, gameId, settingKey: status.settingKey, sourceDirectory: status.sourceDirectory };

            const paths = extractorPaths(gameId);
            let command, args, cwd;
            if (gameId === UNITY) {
                command = tools.python;
                args = ['-B', paths.script, status.sourceDirectory, status.outputDirectory];
                const currentUnityVersion = String(settings.get('current_dofus_unity_version') || '').trim();
                if (currentUnityVersion) args.push('--unity-version', currentUnityVersion);
                cwd = path.dirname(paths.script);
            } else {
                command = process.execPath;
                args = [paths.script, '--input-dir', status.sourceDirectory, '--output-dir', status.outputDirectory];
                if (paths.mapDefIndex) args.push('--mapdef-index', paths.mapDefIndex);
                else if (paths.mapDefDir) args.push('--mapdef-dir', paths.mapDefDir);
                else return { status: 'missing_tool', gameId, tool: 'Retro MapDef data', message: 'The packaged Retro MapDef key index is missing.' };
                cwd = path.dirname(paths.script);
            }

            emit(onProgress, gameId, { status: 'running', phase: 'extract', current: 0, total: 0, sourceDirectory: status.sourceDirectory, outputDirectory: status.outputDirectory });
            const childEnv = gameId === RETRO && process.versions?.electron
                ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
                : process.env;
            const result = await runProcess(command, args, {
                cwd,
                env: childEnv,
                spawnProcess,
                onLine: (line, stream) => forwardLine(onProgress, gameId, line, stream)
            });
            if (result.code !== 0) throw new Error(result.stderr.trim() || `Extractor exited with code ${result.code}`);
            const outputMapCount = jsonMapCount(status.outputDirectory);
            return { status: 'completed', gameId, outputDirectory: status.outputDirectory, outputMapCount, stdout: result.stdout.trim() };
        })();
        jobs.set(gameId, job);
        try {
            const result = await job;
            emit(onProgress, gameId, { ...result, status: result.status, phase: result.status === 'completed' ? 'complete' : result.status });
            if (result.status === 'completed') onRefreshAssets(gameId, result.outputDirectory);
            return result;
        } catch (error) {
            const result = { status: 'failed', gameId, message: String(error.message || error) };
            emit(onProgress, gameId, { ...result, phase: 'failed' });
            return result;
        } finally { jobs.delete(gameId); }
    }

    return { inspect, run, isRunning: gameId => jobs.has(gameId) };
}

module.exports = { createMapExtractionService, UNITY, RETRO, UNITYPY_VERSION };
