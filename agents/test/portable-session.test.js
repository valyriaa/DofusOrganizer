'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { validateRecording } = require('../recordings/validate');
const { auditPortable } = require('../recordings/portable');

test('bundled session records are valid, unique, and free of obvious local details', () => {
    const directory = path.join(__dirname, '..', 'recordings', 'records');
    const files = fs.readdirSync(directory).filter(name => name.endsWith('.json'));
    assert.ok(files.length > 0, 'portable session records must be present');
    const ids = new Set();
    for (const file of files) {
        const record = JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'));
        const result = validateRecording(record);
        assert.equal(result.valid, true, `${file}: ${result.errors.join('; ')}`);
        assert.equal(record.format_version, 3, `${file} is not a reviewed v3 record`);
        assert.ok(!ids.has(record.id), `duplicate portable record ID: ${record.id}`);
        ids.add(record.id);
        assert.deepEqual(auditPortable(record), [], `${file} contains obvious local details`);
        if (record.scope.game === 'shared') assert.deepEqual(record.protocol_knowledge, []);
    }
});

test('the portable index and primary navigation skills have valid local links', () => {
    const root = path.join(__dirname, '..');
    const files = [
        'recordings/index.md',
        'skills/organizer-dofus/SKILL.md',
        'skills/organizer-dofus/references/recording.md',
        'skills/organizer-dofus/references/in-game-skills.md',
        'skills/organizer-dofus/game-skills/navigation/navigating.md',
        'skills/organizer-dofus/game-skills/navigation/cell-pathfinding.md',
        'skills/organizer-dofus/game-skills/navigation/recovery.md',
        'skills/organizer-dofus/game-skills/communication/chat.md',
    ];
    for (const file of files) {
        const absolute = path.join(root, file);
        const text = fs.readFileSync(absolute, 'utf8');
        for (const match of text.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
            const target = match[1].split('#')[0];
            if (!target || /^[a-z]+:/i.test(target)) continue;
            assert.ok(fs.existsSync(path.resolve(path.dirname(absolute), target)), `${file}: broken link ${target}`);
        }
    }
});
