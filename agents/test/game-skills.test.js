'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { discover, defaults } = require('../game-skills/catalog');
const { planRoute } = require('../game-skills/route-planner');
const example = require('../skills/organizer-dofus/examples/recording-v1.example.json');

test('discovers written skills and learned recording entries with scope and errors', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-skills-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const skills = path.join(root, 'skills');
    const records = path.join(root, 'records');
    fs.mkdirSync(path.join(skills, 'travel'), { recursive: true });
    fs.mkdirSync(records);
    fs.writeFileSync(path.join(skills, 'travel', 'potion.md'), '---\nname: use-potion\ngame: unity\ngame_version: "3.0"\n---\n# Potion routes\nVerify the destination.\n');
    fs.writeFileSync(path.join(skills, 'plain.md'), '# Plain potion guide\nNo metadata required.\n');
    fs.writeFileSync(path.join(skills, 'legacy.md'), '# Legacy route\nRecorded type.ankama.com/xyz in realm-2030-01-02.\n');
    const record = JSON.parse(JSON.stringify(example));
    record.scope.game_version = '3.0';
    record.game_knowledge[0].kind = 'workflow';
    record.game_knowledge[0].topic = 'Potion travel';
    record.game_knowledge[0].steps = ['Check item availability', 'Travel to destination'];
    fs.writeFileSync(path.join(records, 'learned.json'), JSON.stringify(record));
    fs.writeFileSync(path.join(records, 'invalid.json'), '{invalid');
    const result = discover({ skillsDirs: [skills], recordingsDirs: [records], query: 'potion', game: 'unity', version: '3.0' });
    assert.equal(result.entries.length, 3);
    const written = result.entries.find(entry => entry.name === 'use-potion');
    assert.equal(written.compatibility, 'matching_scope');
    assert.equal(result.entries.find(entry => entry.name === 'Plain potion guide').compatibility, 'unknown');
    const learned = result.entries.find(entry => entry.source === 'recording');
    assert.equal(learned.recordingId, record.id);
    assert.deepEqual(learned.steps, ['Check item availability', 'Travel to destination']);
    assert.equal(learned.compatibility, 'matching_scope');
    assert.equal(learned.portability, 'legacy_unreviewed');
    assert.equal(result.errors.length, 1);
    const legacy = discover({ skillsDirs: [skills], recordingsDirs: [], query: 'Legacy route' }).entries[0];
    assert.equal(legacy.portability, 'local_details_detected');
    assert.ok(legacy.portabilityWarnings.length > 0);
    assert.equal(discover({ skillsDirs: [skills], recordingsDirs: [records], query: 'use-potion', game: 'retro', version: '3.0' }).entries[0].compatibility, 'mismatch');
    const cli = path.join(__dirname, '../game-skills/catalog.js');
    const run = spawnSync(process.execPath, [cli, '--skills-dir', skills, '--recordings-dir', records, '--query', 'use-potion'], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.ok(JSON.parse(run.stdout).entries.some(entry => entry.path === written.path));
});

test('discovers bundled reviewed portable knowledge by default', () => {
    const bundled = path.resolve(__dirname, '../recordings/records');
    assert.ok(defaults.recordingsDirs.some(directory => path.resolve(directory) === bundled));
    const result = discover({ query: 'navigating between maps' });
    assert.ok(result.entries.some(entry => entry.source === 'recording' && entry.recordingId === 'shared-map-navigation'));
    assert.deepEqual(result.errors, []);
});

test('route planner compares walking and potion routes and tracks consumables across legs', () => {
    const input = {
        start: 'A', goal: 'D', objective: 'time', inventory: { potion: 1 }, facts: { usable: true },
        edges: [
            { id: 'walk-ab', from: 'A', to: 'B', type: 'walk', cost: 1 },
            { id: 'potion-ab', from: 'A', to: 'B', type: 'potion', cost: 0, consume: { potion: 1 }, requires: ['usable'] },
            { id: 'potion-bd', from: 'B', to: 'D', type: 'potion', cost: 0, consume: { potion: 1 }, requires: ['usable'] },
            { id: 'walk-bd', from: 'B', to: 'D', type: 'walk', cost: 10 }
        ]
    };
    const result = planRoute(input);
    assert.equal(result.status, 'found');
    assert.equal(result.cost, 1);
    assert.deepEqual(result.route.map(edge => edge.id), ['walk-ab', 'potion-bd']);
    assert.equal(result.remaining_inventory.potion, 0);
    assert.equal(result.optimality, 'shortest_among_provided_feasible_known_edges');
});

test('unknown travel information is not treated as free or available', () => {
    const input = {
        start: 'A', goal: 'B',
        edges: [
            { id: 'unknown-cost', from: 'A', to: 'B', cost: null },
            { id: 'unknown-item', from: 'A', to: 'B', cost: 0, consume: { potion: 1 } },
            { id: 'unknown-rule', from: 'A', to: 'B', cost: 0, requires: ['allowed'] },
            { id: 'walk', from: 'A', to: 'B', cost: 4 }
        ]
    };
    const result = planRoute(input);
    assert.equal(result.cost, 4);
    assert.deepEqual(result.route.map(edge => edge.id), ['walk']);
    assert.deepEqual(result.skipped, { unknown_cost: 1, unknown_requirement: 1, unknown_inventory: 1 });
    assert.equal(planRoute({ start: 'A', goal: 'B', edges: [] }).status, 'no_known_route');
    assert.equal(planRoute({ ...input, max_states: 1 }).status, 'limit_reached');
    assert.throws(() => planRoute({ start: 'A', goal: 'B', edges: [{ id: 'bad', from: 'A', to: 'B', cost: -1 }] }), /Invalid cost/);
});

test('route planner CLI reads route data and reports the selected potion', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-route-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const file = path.join(root, 'route.json');
    fs.writeFileSync(file, JSON.stringify({ start: 'A', goal: 'C', inventory: { potion: 1 }, edges: [
        { id: 'walk-ab', from: 'A', to: 'B', cost: 1 },
        { id: 'walk-bc', from: 'B', to: 'C', cost: 1 },
        { id: 'potion-ac', from: 'A', to: 'C', cost: 0.5, consume: { potion: 1 } }
    ] }));
    const result = spawnSync(process.execPath, [path.join(__dirname, '../game-skills/route-planner.js'), file], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).route[0].id, 'potion-ac');
});
