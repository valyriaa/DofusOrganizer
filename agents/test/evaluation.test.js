'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const sessions = require('../recordings/session');
const { validateRecording } = require('../recordings/validate');
const { discover } = require('../game-skills/catalog');
const template = require('../skills/organizer-dofus/examples/portable-knowledge-v3.example.json');

function review(draft, id, localIdentifiers = []) {
    const timeline = sessions.inspect(draft, id).timeline;
    return { local_identifiers: localIdentifiers, summaries: timeline.map(event => event.task || event.request || event.detail || event.feedback) };
}

function setup(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-eval-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return { root, draft: path.join(root, 'drafts'), output: path.join(root, 'records', 'fight.json') };
}

test('retries and notes persist incrementally; only explicit success publishes all attempts', t => {
    const { draft, output } = setup(t);
    const id = 'session-1';
    sessions.startSession(draft, id, 'Learn a fight');
    sessions.addNote(draft, id, { kind: 'comment', source: 'user', detail: 'The monster moved first.', observedAt: 1234 });
    assert.throws(() => sessions.publish(draft, id, template, output), /success evaluation/);
    assert.equal(fs.existsSync(output), false);
    sessions.startAttempt(draft, id, 'attempt-1', 'Defeat the monster');
    sessions.addNote(draft, id, { kind: 'action', source: 'agent', detail: 'Tried a close-range action.' });
    sessions.addNote(draft, id, { kind: 'error', source: 'game', detail: 'The action failed.' });
    assert.throws(() => sessions.startAttempt(draft, id, 'attempt-2', 'Retry'), /needs user evaluation/);
    assert.throws(() => sessions.publish(draft, id, template, output), /success evaluation/);
    sessions.evaluate(draft, id, 'repeat', 'Try again from farther away.');
    assert.equal(sessions.inspect(draft, id).state.attempts[0].verdict, 'repeat');
    assert.throws(() => sessions.publish(draft, id, template, output), /success evaluation/);
    sessions.addNote(draft, id, { kind: 'revision', source: 'agent', detail: 'Adjusted the approach.' });
    sessions.startAttempt(draft, id, 'attempt-2', 'Defeat the monster again');
    sessions.addNote(draft, id, { kind: 'result', source: 'game', detail: 'The target was defeated.' });
    sessions.evaluate(draft, id, 'success', 'That succeeded.');
    sessions.addNote(draft, id, { kind: 'comment', source: 'user', detail: 'The second approach worked.' });
    assert.equal(fs.existsSync(output), false);
    const result = sessions.publish(draft, id, template, output, review(draft, id));
    assert.equal(result.attempts, 2);
    const recording = JSON.parse(fs.readFileSync(output, 'utf8'));
    assert.equal(recording.format_version, 3);
    assert.equal(validateRecording(recording).valid, true);
    assert.deepEqual(recording.evaluation.timeline.filter(event => event.type === 'evaluation').map(event => event.verdict), ['repeat', 'success']);
    assert.ok(recording.evaluation.timeline.some(event => event.kind === 'error' && event.detail === 'The action failed.'));
    assert.ok(recording.evaluation.timeline.some(event => event.kind === 'comment' && event.detail === 'The monster moved first.'));
    const localTimeline = sessions.inspect(draft, id).timeline;
    assert.deepEqual(recording.evaluation.timeline.map(event => event.type), localTimeline.map(event => event.type));
    assert.ok(localTimeline.some(event => event.kind === 'comment' && event.observed_at === 1234));
    assert.ok(!JSON.stringify(recording).includes(id));
    assert.throws(() => sessions.addNote(draft, id, { kind: 'comment', source: 'user', detail: 'late' }), /cannot be modified/);
    assert.throws(() => sessions.publish(draft, id, template, path.join(path.dirname(output), 'again.json')), /already been published/);
    assert.equal(discover({ skillsDirs: [], recordingsDirs: [path.dirname(output)], query: 'map' }).entries.length, 1);
});

test('evaluated records reject missing success, invalid ordering, and overwritten files', t => {
    const { draft, output } = setup(t);
    sessions.startSession(draft, 's', 'Test');
    sessions.startAttempt(draft, 's', 'a', 'Attempt');
    assert.throws(() => sessions.evaluate(draft, 's', 'success', ''), /Invalid timeline event/);
    sessions.evaluate(draft, 's', 'success', 'Succeeded');
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, 'existing');
    assert.throws(() => sessions.publish(draft, 's', template, output, review(draft, 's')), /EEXIST/);
    assert.equal(fs.readFileSync(output, 'utf8'), 'existing');
    assert.equal(sessions.inspect(draft, 's').state.published, false);
    const other = path.join(path.dirname(output), 'other.json');
    sessions.publish(draft, 's', template, other, review(draft, 's'));
    const result = JSON.parse(fs.readFileSync(other, 'utf8'));
    const withoutSuccess = JSON.parse(JSON.stringify(result));
    withoutSuccess.evaluation.timeline = withoutSuccess.evaluation.timeline.filter(item => item.type !== 'evaluation');
    assert.equal(validateRecording(withoutSuccess).valid, false);
    const withoutPublish = JSON.parse(JSON.stringify(result));
    withoutPublish.evaluation.timeline.pop();
    assert.equal(validateRecording(withoutPublish).valid, false);
});

test('session CLI supports an incremental recording across separate invocations', t => {
    const { draft, output } = setup(t);
    const cli = path.join(__dirname, '../recordings/session.js');
    const fixture = path.join(__dirname, '../skills/organizer-dofus/examples/portable-knowledge-v3.example.json');
    const call = (...args) => spawnSync(process.execPath, [cli, ...args, '--dir', draft, '--id', 's'], { encoding: 'utf8' });
    assert.equal(call('start', '--task', 'Learn movement').status, 0);
    assert.equal(call('attempt', '--attempt', 'one', '--request', 'Move left').status, 0);
    assert.equal(call('note', '--kind', 'result', '--source', 'game', '--detail', 'Movement failed').status, 0);
    assert.equal(call('evaluate', '--verdict', 'repeat', '--feedback', 'Repeat').status, 0);
    assert.equal(call('attempt', '--attempt', 'two', '--request', 'Move left').status, 0);
    assert.equal(call('evaluate', '--verdict', 'success', '--feedback', 'Success').status, 0);
    const skillDraft = path.join(path.dirname(draft), 'skill-draft.md');
    const identifiers = path.join(path.dirname(draft), 'identifiers.json');
    const publishedSkill = path.join(path.dirname(draft), 'skills', 'movement.md');
    fs.writeFileSync(skillDraft, '# Movement\nCompare current schemas and verify the result.\n');
    fs.writeFileSync(identifiers, JSON.stringify(['abcd']));
    const skillResult = call('publish-skill', '--input', skillDraft, '--identifiers', identifiers, '--output', publishedSkill);
    assert.equal(skillResult.status, 0, skillResult.stderr);
    assert.ok(fs.existsSync(publishedSkill));
    const reviewFile = path.join(path.dirname(draft), 'review.json');
    fs.writeFileSync(reviewFile, JSON.stringify(review(draft, 's')));
    const published = call('publish', '--knowledge', fixture, '--review', reviewFile, '--output', output);
    assert.equal(published.status, 0, published.stderr);
    assert.equal(validateRecording(JSON.parse(fs.readFileSync(output, 'utf8'))).valid, true);
});

test('publishing rejects local names and requires one portable summary per event', t => {
    const { draft, output } = setup(t);
    const id = 'realm-teleport-2030-01-02';
    sessions.startSession(draft, id, 'Learn teleport');
    sessions.addNote(draft, id, { kind: 'observation', source: 'game', detail: 'abcd was zero in this session.' });
    sessions.startAttempt(draft, id, 'local-attempt', 'Try the action');
    sessions.evaluate(draft, id, 'success', 'The user confirmed success.');
    assert.throws(() => sessions.publish(draft, id, template, output), /portability review/);
    assert.throws(() => sessions.publish(draft, id, template, output, { local_identifiers: ['abcd'], summaries: ['too few'] }), /every local journal event/);
    assert.throws(() => sessions.publish(draft, id, template, output, review(draft, id, ['abcd'])), /local details/);
    const summaries = ['Learn the action', 'A displayed zero might be an absent field default.', 'Try the action', 'The user confirmed success.'];
    const leaking = JSON.parse(JSON.stringify(template));
    leaking.game_knowledge[0].claim += ' Candidate packet route type.ankama.com/xyz included abcd.';
    assert.throws(() => sessions.publish(draft, id, leaking, output, { summaries, local_identifiers: ['abcd'] }), /local details/);
    const localBefore = sessions.inspect(draft, id).timeline;
    sessions.publish(draft, id, template, output, { summaries, local_identifiers: ['abcd'] });
    const published = JSON.parse(fs.readFileSync(output, 'utf8'));
    assert.ok(!JSON.stringify(published).includes('abcd'));
    assert.ok(!JSON.stringify(published).includes(id));
    assert.deepEqual(sessions.inspect(draft, id).timeline.slice(0, -1), localBefore);
    assert.equal(validateRecording(published).valid, true);
});

test('draft corruption and concurrent locks are reported without discarding data', t => {
    const { draft } = setup(t);
    const { file } = sessions.startSession(draft, 'locked', 'Training');
    const lock = `${file}.lock`;
    fs.writeFileSync(lock, 'in use');
    assert.throws(() => sessions.addNote(draft, 'locked', { kind: 'comment', source: 'user', detail: 'hello' }), /locked/);
    fs.unlinkSync(lock);
    fs.appendFileSync(file, '{"type":');
    const before = fs.readFileSync(file, 'utf8');
    assert.throws(() => sessions.inspect(draft, 'locked'), /journal is incomplete/);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.equal(fs.existsSync(lock), false);
});

test('publishing a learned Markdown skill requires user success and rejects local identifiers', t => {
    const { root, draft } = setup(t);
    const id = 'private-session';
    const output = path.join(root, 'skills', 'movement.md');
    sessions.startSession(draft, id, 'Learn movement');
    sessions.startAttempt(draft, id, 'first', 'Move');
    const generic = '# Movement\n\nCompare current schemas and observe the result.\n';
    assert.throws(() => sessions.publishSkill(draft, id, generic, output, ['abcd']), /success evaluation/);
    sessions.evaluate(draft, id, 'success', 'Succeeded');
    assert.throws(() => sessions.publishSkill(draft, id, '# Movement\nUse field abcd.', output, ['abcd']), /local details/);
    assert.throws(() => sessions.publishSkill(draft, id, '# Movement\nReplay type.ankama.com/xyz.', output, []), /local details/);
    assert.equal(fs.existsSync(output), false);
    assert.equal(sessions.publishSkill(draft, id, generic, output, ['abcd']).file, output);
    assert.equal(fs.readFileSync(output, 'utf8'), generic);
    assert.equal(sessions.inspect(draft, id).state.published, false);
    assert.throws(() => sessions.publishSkill(draft, id, generic, output, ['abcd']), /EEXIST/);
});
