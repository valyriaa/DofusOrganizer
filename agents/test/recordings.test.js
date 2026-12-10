'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { validateRecording } = require('../recordings/validate');
const { auditPortable } = require('../recordings/portable');
const example = require('../skills/organizer-dofus/examples/recording-v1.example.json');
const v3Draft = require('../skills/organizer-dofus/examples/portable-knowledge-v3.example.json');

const copy = value => JSON.parse(JSON.stringify(value));
const testOnlyProtocolCandidate = () => ({
    id: 'test-only-candidate', raw_type: 'synthetic-wire-type', mapped_type: null,
    direction: 'client_to_server', meaning: 'Synthetic validator fixture only.', status: 'hypothesis',
    evidence: [], fields: [{ raw_path: ['synthetic_field'], mapped_path: null, meaning: 'test field', status: 'hypothesis', evidence: [] }]
});

test('portable examples retain generic knowledge and no packet mappings', () => {
    const record = copy(example);
    assert.deepEqual(validateRecording(record), { valid: true, errors: [] });
    assert.equal(record.game_knowledge[0].topic, 'map and cells');
    assert.deepEqual(record.protocol_knowledge, []);
    assert.equal(record.scope.game_version, null);
});

test('validates protocol scope, evidence, IDs, format and unexpected player state', () => {
    const cases = [];
    const sharedProtocol = copy(example);
    sharedProtocol.scope.game = 'shared';
    assert.equal(validateRecording(sharedProtocol).valid, true);
    const badVersion = copy(example);
    badVersion.format_version = 2;
    cases.push(badVersion);
    const playerData = copy(example);
    playerData.current_player = { name: 'someone' };
    cases.push(playerData);
    const noEvidence = copy(example);
    noEvidence.game_knowledge[0].evidence = [];
    cases.push(noEvidence);
    const claimedField = copy(example);
    claimedField.protocol_knowledge = [testOnlyProtocolCandidate()];
    claimedField.protocol_knowledge[0].fields[0].status = 'confirmed';
    claimedField.protocol_knowledge[0].fields[0].mapped_path = null;
    claimedField.protocol_knowledge[0].fields[0].evidence = [{ kind: 'observation', summary: 'Evidence' }];
    cases.push(claimedField);
    const duplicate = copy(example);
    duplicate.protocol_knowledge = [testOnlyProtocolCandidate()];
    duplicate.protocol_knowledge[0].id = duplicate.game_knowledge[0].id;
    cases.push(duplicate);
    const empty = copy(example);
    empty.game_knowledge = [];
    empty.protocol_knowledge = [];
    cases.push(empty);
    for (const invalid of cases) assert.equal(validateRecording(invalid).valid, false);
    assert.match(validateRecording(duplicate).errors.join(' '), /duplicate knowledge id/);
});

test('shared and Retro game-only records are valid without packet mappings', () => {
    const record = copy(example);
    record.scope = { game: 'shared', game_version: null, realm: null, protocol_fingerprint: null };
    record.protocol_knowledge = [];
    assert.equal(validateRecording(record).valid, true);
    record.scope = { game: 'retro', game_version: null, realm: 'world', protocol_fingerprint: null };
    record.protocol_knowledge = [];
    assert.equal(validateRecording(record).valid, true);
});

test('legacy v2 recordings remain readable but portable v3 rejects version-specific mappings', () => {
    const legacy = copy(example);
    legacy.format_version = 2;
    legacy.evaluation = { timeline: [
        { type: 'session_started', at: 1, session_id: 'old', task: 'test' },
        { type: 'attempt_started', at: 2, attempt_id: 'a', request: 'try' },
        { type: 'evaluation', at: 3, attempt_id: 'a', verdict: 'success', feedback: 'good' },
        { type: 'session_published', at: 4 }
    ] };
    assert.equal(validateRecording(legacy).valid, true);
    const portable = copy(v3Draft);
    portable.evaluation = { timeline: [
        { sequence: 1, type: 'session_started', task: 'Learn the action' },
        { sequence: 2, type: 'attempt_started', attempt: 1, request: 'Try the action' },
        { sequence: 3, type: 'evaluation', attempt: 1, verdict: 'success', feedback: 'Succeeded' },
        { sequence: 4, type: 'session_published' }
    ] };
    assert.equal(validateRecording(portable).valid, true);
    const packetMapping = copy(portable);
    packetMapping.protocol_knowledge = [testOnlyProtocolCandidate()];
    assert.equal(validateRecording(packetMapping).valid, false);
    const pinnedProtocol = copy(portable);
    pinnedProtocol.scope.protocol_fingerprint = `sha256:${'a'.repeat(64)}`;
    assert.equal(validateRecording(pinnedProtocol).valid, false);
    const reordered = copy(portable);
    reordered.evaluation.timeline[1].sequence = 9;
    assert.equal(validateRecording(reordered).valid, false);
    portable.protocol_knowledge = [testOnlyProtocolCandidate()];
    assert.equal(validateRecording(portable).valid, false);
});

test('portability audit detects known local details without guessing short identifiers', () => {
    const text = 'In realm-teleport-2030-01-02, type.ankama.com/xyz had field abcd.';
    const findings = auditPortable(text, ['abcd']);
    assert.ok(findings.some(item => item.includes('type URL')));
    assert.ok(findings.some(item => item.includes('date or session')));
    assert.ok(findings.some(item => item.includes('supplied local identifier')));
    assert.deepEqual(auditPortable('Compare the semantic owner field with the current actor.', ['abcd']), []);
    assert.deepEqual(auditPortable('A longer identifier abcdextra is not the same token.', ['abcd']), []);
});

test('validation CLI accepts a file and rejects missing or invalid files', () => {
    const cli = path.join(__dirname, '../recordings/validate.js');
    const fixture = path.join(__dirname, '../skills/organizer-dofus/examples/recording-v1.example.json');
    const valid = spawnSync(process.execPath, [cli, fixture], { encoding: 'utf8' });
    assert.equal(valid.status, 0, valid.stderr);
    assert.match(valid.stdout, /Valid portable recording/);
    const missing = spawnSync(process.execPath, [cli, path.join(__dirname, 'missing-record.json')], { encoding: 'utf8' });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /Cannot read recording/);
    assert.equal(spawnSync(process.execPath, [cli], { encoding: 'utf8' }).status, 2);
});
