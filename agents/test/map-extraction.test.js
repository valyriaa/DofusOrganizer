'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createMapExtractionService } = require('../../app/map-extraction');
const retroExtractor = require('../diagnostics/retro/extractor_cli');

test('map extraction derives Unity and Retro source/output paths from Settings', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-map-extraction-'));
    try {
        const dofusPath = path.join(root, 'Dofus3');
        const retroPath = path.join(root, 'Retro');
        const unitySource = path.join(dofusPath, 'Dofus_Data', 'StreamingAssets', 'Content', 'Map', 'Data');
        const retroSource = path.join(retroPath, 'resources', 'app', 'retroclient', 'data', 'maps');
        fs.mkdirSync(unitySource, { recursive: true });
        fs.mkdirSync(retroSource, { recursive: true });
        const settings = {
            get(key) { return key === 'dofusPath' ? dofusPath : key === 'retroPath' ? retroPath : ''; }
        };
        const service = createMapExtractionService({
            settings, userDataDir: path.join(root, '.dd-organize', 'default'),
            homeDirectory: root, appDir: path.join(__dirname, '../../app'), packaged: false
        });

        const unity = service.inspect(1);
        const retro = service.inspect(101);
        assert.equal(unity.sourceDirectory, unitySource);
        assert.equal(unity.sourceExists, true);
        assert.equal(unity.outputDirectory, path.join(root, '.dd-organize', 'default', 'maps_out'));
        assert.equal(retro.sourceDirectory, retroSource);
        assert.equal(retro.sourceExists, true);
        assert.equal(retro.outputDirectory, path.join(root, '.dd-organize', 'retro', 'maps_out'));
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('missing game source returns a Settings correction prompt without launching a process', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-map-extraction-missing-'));
    const progress = [];
    try {
        const service = createMapExtractionService({
            settings: { get: key => key === 'dofusPath' ? path.join(root, 'Dofus3') : '' },
            userDataDir: path.join(root, '.dd-organize', 'default'),
            homeDirectory: root,
            appDir: path.join(__dirname, '../../app'),
            packaged: false
        });
        const result = await service.run(1, update => progress.push(update));
        assert.equal(result.status, 'missing_source');
        assert.equal(result.settingKey, 'dofusPath');
        assert.match(progress[progress.length - 1].sourceDirectory, /Dofus_Data/);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Retro CLI progress lines are forwarded to the extraction view', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-map-extraction-progress-'));
    try {
        const retroPath = path.join(root, 'Retro');
        fs.mkdirSync(path.join(retroPath, 'resources', 'app', 'retroclient', 'data', 'maps'), { recursive: true });
        const resourcesPath = path.join(root, 'resources');
        const packagedRetro = path.join(resourcesPath, 'app', 'agent-knowledge', 'map-extractors', 'retro');
        fs.mkdirSync(packagedRetro, { recursive: true });
        fs.writeFileSync(path.join(packagedRetro, 'extractor_cli.js'), '');
        const packagedIndex = path.join(packagedRetro, 'mapdef-index.json');
        fs.writeFileSync(packagedIndex, '{}');
        const progress = [];
        let invokedArgs;
        const spawnProcess = (_command, args) => {
            invokedArgs = args;
            const child = new EventEmitter();
            child.stdout = new EventEmitter();
            child.stderr = new EventEmitter();
            setImmediate(() => {
                child.stdout.emit('data', Buffer.from('PROGRESS {"gameId":101,"phase":"extract","current":1,"total":1,"mapId":12,"mapStatus":"decoded"}\n'));
                child.stdout.emit('data', Buffer.from('SUMMARY {"maps":1,"decoded":1}\n'));
                child.stdout.emit('end');
                child.stderr.emit('end');
                child.emit('close', 0, null);
            });
            return child;
        };
        const service = createMapExtractionService({
            settings: { get: key => key === 'retroPath' ? retroPath : '' },
            userDataDir: path.join(root, '.dd-organize', 'default'),
            homeDirectory: root,
            appDir: path.join(__dirname, '../../app'),
            resourcesPath,
            packaged: true,
            spawnProcess
        });
        const result = await service.run(101, update => progress.push(update));
        assert.equal(result.status, 'completed');
        assert.deepEqual(invokedArgs.slice(-2), ['--mapdef-index', packagedIndex]);
        assert.ok(progress.some(update => update.status === 'running' && update.mapId === 12 && update.mapStatus === 'decoded'));
        assert.ok(progress.some(update => update.phase === 'complete'));
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('development Retro extraction reads the generated diagnostics MapDef index', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-retro-dev-index-'));
    try {
        const appDir = path.join(root, 'app');
        const agentRoot = path.join(root, 'agents');
        const retroPath = path.join(root, 'Retro');
        const sourceDirectory = path.join(retroPath, 'resources', 'app', 'retroclient', 'data', 'maps');
        const extractorDirectory = path.join(agentRoot, 'diagnostics', 'retro');
        fs.mkdirSync(sourceDirectory, { recursive: true });
        fs.mkdirSync(extractorDirectory, { recursive: true });
        const mapDefIndex = path.join(extractorDirectory, 'mapdef-index.json');
        fs.writeFileSync(path.join(extractorDirectory, 'extractor_cli.js'), '');
        fs.writeFileSync(mapDefIndex, '{}');
        let invokedArgs;
        const spawnProcess = (_command, args) => {
            invokedArgs = args;
            const child = new EventEmitter();
            child.stdout = new EventEmitter();
            child.stderr = new EventEmitter();
            setImmediate(() => {
                child.stdout.emit('data', Buffer.from('SUMMARY {"maps":0}\n'));
                child.stdout.emit('end');
                child.stderr.emit('end');
                child.emit('close', 0, null);
            });
            return child;
        };
        const service = createMapExtractionService({
            settings: { get: key => key === 'retroPath' ? retroPath : '' },
            userDataDir: path.join(root, '.dd-organize', 'default'),
            homeDirectory: root,
            appDir,
            spawnProcess
        });

        const result = await service.run(101);
        assert.equal(result.status, 'completed');
        assert.deepEqual(invokedArgs.slice(-2), ['--mapdef-index', mapDefIndex]);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Unity extraction installs UnityPy into a private venv and forwards bundle progress', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-unity-extraction-'));
    try {
        const dofusPath = path.join(root, 'Dofus3');
        const sourceDirectory = path.join(dofusPath, 'Dofus_Data', 'StreamingAssets', 'Content', 'Map', 'Data');
        fs.mkdirSync(sourceDirectory, { recursive: true });
        const userDataDir = path.join(root, '.dd-organize', 'default');
        const resourcesPath = path.join(root, 'resources');
        const packagedUnity = path.join(resourcesPath, 'app', 'agent-knowledge', 'map-extractors', 'unity');
        fs.mkdirSync(packagedUnity, { recursive: true });
        fs.writeFileSync(path.join(packagedUnity, 'extract_maps.py'), '');
        fs.writeFileSync(path.join(packagedUnity, 'requirements.txt'), 'UnityPy==1.25.4\n');
        const progress = [];
        let unityExtractorArgs;
        const spawnProcess = (command, args) => {
            const child = new EventEmitter();
            child.stdout = new EventEmitter();
            child.stderr = new EventEmitter();
            setImmediate(() => {
                let code = 0;
                if (args.includes('--version')) {
                    child.stdout.emit('data', Buffer.from('Python 3.11.0\n'));
                } else if (args.includes('venv')) {
                    const venv = args[args.indexOf('venv') + 1];
                    const python = process.platform === 'win32' ? path.join(venv, 'Scripts', 'python.exe') : path.join(venv, 'bin', 'python');
                    fs.mkdirSync(path.dirname(python), { recursive: true });
                    fs.writeFileSync(python, 'test-python');
                } else if (args[0] === '-c') {
                    code = 1; // UnityPy is absent, so the service should install requirements.
                } else if (args[0] === '-m' && args[1] === 'pip') {
                    child.stdout.emit('data', Buffer.from('Collecting UnityPy==1.25.4\n'));
                } else if (args.some(argument => String(argument).endsWith('extract_maps.py'))) {
                    unityExtractorArgs = args;
                    const outputDirectory = args[3];
                    fs.mkdirSync(outputDirectory, { recursive: true });
                    fs.writeFileSync(path.join(outputDirectory, '12.json'), '{}');
                    child.stdout.emit('data', Buffer.from('PROGRESS {"gameId":1,"phase":"extract","current":1,"total":1,"bundle":"maps.bundle","maps":1,"written":1}\n'));
                    child.stdout.emit('data', Buffer.from('SUMMARY {"bundlesFound":1,"assetsSeen":1,"written":1,"errors":[]}\n'));
                }
                child.stdout.emit('end');
                child.stderr.emit('end');
                child.emit('close', code, null);
            });
            return child;
        };
        const service = createMapExtractionService({
            settings: { get: key => key === 'dofusPath' ? dofusPath : key === 'current_dofus_unity_version' ? '6000.2.10f1' : '' },
            userDataDir, homeDirectory: root,
            resourcesPath,
            packaged: true,
            spawnProcess
        });

        const result = await service.run(1, update => progress.push(update));
        assert.equal(result.status, 'completed');
        assert.equal(result.outputMapCount, 1);
        assert.deepEqual(unityExtractorArgs.slice(-2), ['--unity-version', '6000.2.10f1']);
        assert.ok(progress.some(update => update.phase === 'install' && /UnityPy/.test(update.message || '')));
        assert.ok(progress.some(update => update.status === 'running' && update.bundle === 'maps.bundle'));
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('packaged Retro MapDef index preserves versioned keys without bundling source plaintext', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-retro-mapdefs-'));
    try {
        fs.writeFileSync(path.join(root, 'one.lua'), 'local map = MapDef(12, "20240102030405", "001122aabbcc", "plain-cell-data", 3, 3, 4, 5, 6)\n');
        const index = retroExtractor.buildMapDefIndex(root);
        assert.equal(index.format, 'dofus-retro-mapdef-key-index');
        assert.equal(index.format_version, 1);
        assert.deepEqual(index.records, [{ mapId: 12, date: '20240102030405', key: '001122aabbcc', width: 3, height: 3, x: 4, y: 5, subAreaId: 6 }]);
        const file = path.join(root, 'mapdef-index.json');
        fs.writeFileSync(file, JSON.stringify(index));
        const parsed = retroExtractor.parseMapDefIndex(file);
        assert.equal(parsed.get('12_20240102030405').key, '001122aabbcc');
        assert.equal(parsed.get('12_20240102030405').plainData, null);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Retro MapDef index records are generated in stable map/date order', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-retro-mapdef-sort-'));
    try {
        fs.writeFileSync(path.join(root, 'second.lua'), 'MapDef(20, "20240102030406", "aabb", "plain", 3, 3, 1, 2, 3)\n');
        fs.writeFileSync(path.join(root, 'first.lua'), 'MapDef(12, "20240102030405", "0011", "plain", 3, 3, 1, 2, 3)\n');
        const index = retroExtractor.buildMapDefIndex(root);
        assert.deepEqual(index.records.map(record => [record.mapId, record.date]), [
            [12, '20240102030405'], [20, '20240102030406']
        ]);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
