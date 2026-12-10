'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('documented portable files work in a clean agent directory', t => {
    const source = path.join(__dirname, '..');
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-portable-transfer-'));
    t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
    const copy = (relative, directory = false) => {
        const target = path.join(temporary, relative);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        if (directory) {
            fs.cpSync(path.join(source, relative), target, { recursive: true,
                filter: item => path.basename(item) !== '.DS_Store' });
        } else fs.copyFileSync(path.join(source, relative), target);
    };
    copy('skills/organizer-dofus', true);
    copy('game-skills', true);
    copy('recordings/records', true);
    for (const file of ['recordings/index.md', 'recordings/validate.js', 'recordings/evaluation.js',
                        'recordings/portable.js', 'package.json', 'package-lock.json', 'PORTABILITY.md']) copy(file);
    // Equivalent to installing the documented package dependencies in the copy.
    const env = { ...process.env, HOME: temporary, USERPROFILE: temporary,
                  NODE_PATH: path.join(source, 'node_modules') };
    const run = spawnSync(process.execPath, [path.join(temporary, 'game-skills', 'catalog.js')],
                          { cwd: temporary, env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const result = JSON.parse(run.stdout);
    assert.deepEqual(result.errors, []);
    const records = new Set(result.entries.filter(entry => entry.source === 'recording').map(entry => entry.recordingId));
    for (const id of ['shared-map-navigation', 'shared-navigation-boundaries', 'unity-cell-routing',
                      'unity-map-asset-discovery', 'unity-mixed-map-navigation', 'unity-interaction-and-chat-workflows']) {
        assert.ok(records.has(id), `portable record missing after transfer: ${id}`);
    }
    assert.ok(result.entries.some(entry => entry.name === 'navigating'));
    assert.ok(result.entries.some(entry => entry.name === 'unity-chat-discovery'));
    assert.ok(fs.existsSync(path.join(temporary, 'game-skills', 'navigation-vm.js')));
    assert.ok(!fs.existsSync(path.join(temporary, 'maps_out')), 'private map data is not bundled');
});
