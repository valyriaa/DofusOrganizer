'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { replayTimeline } = require('./evaluation');
const { validateRecording } = require('./validate');
const { auditPortable, portableTimeline } = require('./portable');

const defaultDir = path.join(os.homedir(), '.organizer-dofus-agent', 'recordings', 'drafts');
const validId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function withLock(dir, id, callback) {
    if (typeof id !== 'string' || !validId.test(id)) throw new Error('Invalid session ID.');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${id}.jsonl`);
    const lock = `${file}.lock`;
    let fd;
    try { fd = fs.openSync(lock, 'wx', 0o600); }
    catch (error) {
        if (error.code === 'EEXIST') throw new Error(`Session is locked: ${lock}`);
        throw error;
    }
    try { return callback(file); }
    finally {
        try { fs.closeSync(fd); }
        finally { fs.unlinkSync(lock); }
    }
}

function readTimeline(file) {
    const data = fs.readFileSync(file, 'utf8');
    if (!data.endsWith('\n')) throw new Error('Draft journal is incomplete; preserve it and resolve the truncated entry before continuing.');
    try { return data.trimEnd().split('\n').map(line => JSON.parse(line)); }
    catch (error) { throw new Error(`Invalid draft journal: ${error.message}`); }
}

function append(file, event, create = false) {
    const fd = fs.openSync(file, create ? 'wx' : 'a', 0o600);
    try {
        fs.writeFileSync(fd, JSON.stringify(event) + '\n');
        fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
}

function startSession(dir, id, task) {
    return withLock(dir, id, file => {
        const event = { type: 'session_started', at: Date.now(), session_id: id, task };
        const state = replayTimeline([event]);
        append(file, event, true);
        return { file, state };
    });
}

function update(dir, id, makeEvent) {
    return withLock(dir, id, file => {
        const timeline = readTimeline(file);
        const current = replayTimeline(timeline);
        const event = makeEvent(current);
        const state = replayTimeline([...timeline, event]);
        append(file, event);
        return { file, state, event };
    });
}

function startAttempt(dir, id, attemptId, request) {
    return update(dir, id, () => ({ type: 'attempt_started', at: Date.now(), attempt_id: attemptId, request }));
}

function addNote(dir, id, { kind, source, detail, observedAt }) {
    return update(dir, id, state => {
        const event = { type: 'note', at: Date.now(), attempt_id: state.currentAttempt, kind, source, detail };
        if (observedAt !== undefined) event.observed_at = observedAt;
        return event;
    });
}

// This transition must only be invoked for an explicit user verdict.
function evaluate(dir, id, verdict, feedback) {
    return update(dir, id, state => ({ type: 'evaluation', at: Date.now(), attempt_id: state.currentAttempt, verdict, feedback }));
}

function inspect(dir, id) {
    return withLock(dir, id, file => {
        const timeline = readTimeline(file);
        return { file, state: replayTimeline(timeline), timeline };
    });
}

function writeExclusive(output, content) {
    if (typeof output !== 'string' || !output) throw new Error('Output path is required.');
    const target = path.resolve(output);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temporary = path.join(path.dirname(target), `.${path.basename(target)}.${crypto.randomBytes(12).toString('hex')}.tmp`);
    const fd = fs.openSync(temporary, 'wx', 0o600);
    try {
        fs.writeFileSync(fd, content);
        fs.fsyncSync(fd);
    } catch (error) {
        fs.closeSync(fd);
        fs.unlinkSync(temporary);
        throw error;
    }
    fs.closeSync(fd);
    try { fs.linkSync(temporary, target); }
    finally { fs.unlinkSync(temporary); }
    return target;
}

function publishSkill(dir, id, text, output, localIdentifiers) {
    return withLock(dir, id, file => {
        const state = replayTimeline(readTimeline(file));
        if (!state.approved || state.currentAttempt) throw new Error('User success evaluation is required before publishing a skill.');
        if (typeof text !== 'string' || !text.trim()) throw new Error('Skill text is required.');
        if (typeof output !== 'string' || path.extname(output).toLowerCase() !== '.md') throw new Error('Skill output must be a Markdown file.');
        if (!Array.isArray(localIdentifiers)) throw new Error('A local identifier list is required for skill review.');
        const findings = auditPortable(text, [id, ...localIdentifiers]);
        if (findings.length) throw new Error(`Skill contains local details: ${findings.join('; ')}`);
        return { file: writeExclusive(output, text), localJournal: file };
    });
}

function publish(dir, id, knowledge, output, review) {
    return withLock(dir, id, file => {
        const timeline = readTimeline(file);
        const state = replayTimeline(timeline);
        if (!state.approved || state.currentAttempt) throw new Error('User success evaluation is required before publishing.');
        if (state.published) throw new Error('This session has already been published.');
        if (!knowledge || knowledge.format_version !== 3 || Object.hasOwn(knowledge, 'evaluation')) throw new Error('Knowledge input must be a version 3 knowledge draft without an evaluation.');
        if (!review || !Array.isArray(review.local_identifiers)) throw new Error('A portability review with local_identifiers and one summary per journal event is required.');
        const publishedEvent = { type: 'session_published', at: Date.now() };
        const recording = { ...knowledge, evaluation: { timeline: portableTimeline(timeline, review.summaries) } };
        const findings = auditPortable({ id: recording.id, title: recording.title, conditions: recording.scope?.conditions, game_knowledge: recording.game_knowledge, protocol_knowledge: recording.protocol_knowledge, evaluation: recording.evaluation }, [id, ...review.local_identifiers]);
        if (findings.length) throw new Error(`Portable record contains local details: ${findings.join('; ')}`);
        const validation = validateRecording(recording);
        if (!validation.valid) throw new Error(`Invalid evaluated recording: ${validation.errors.join('; ')}`);
        const target = writeExclusive(output, JSON.stringify(recording, null, 2) + '\n');
        append(file, publishedEvent);
        return { file: target, id: recording.id, attempts: state.attempts.length, localJournal: file };
    });
}

function cli(argv) {
    const command = argv[0];
    const allowed = {
        start: ['--task'], attempt: ['--attempt', '--request'], note: ['--kind', '--source', '--detail', '--observed-at'],
        evaluate: ['--verdict', '--feedback'], show: [], publish: ['--knowledge', '--review', '--output'],
        'publish-skill': ['--input', '--identifiers', '--output']
    };
    if (!Object.hasOwn(allowed, command)) throw new Error('Use start, attempt, note, evaluate, show, publish or publish-skill; see the evaluation reference.');
    const options = {};
    for (let i = 1; i < argv.length; i++) {
        const flag = argv[i];
        if (!['--dir', '--id', ...allowed[command]].includes(flag) || i + 1 >= argv.length || Object.hasOwn(options, flag)) throw new Error(`Invalid option: ${flag}`);
        options[flag] = argv[++i];
    }
    const dir = options['--dir'] || defaultDir;
    const id = options['--id'];
    switch (command) {
        case 'start': return startSession(dir, id, options['--task']);
        case 'attempt': return startAttempt(dir, id, options['--attempt'], options['--request']);
        case 'note': return addNote(dir, id, { kind: options['--kind'], source: options['--source'], detail: options['--detail'], observedAt: options['--observed-at'] === undefined ? undefined : Number(options['--observed-at']) });
        case 'evaluate': return evaluate(dir, id, options['--verdict'], options['--feedback']);
        case 'show': return inspect(dir, id);
        case 'publish': {
            if (!options['--knowledge'] || !options['--review'] || !options['--output']) throw new Error('publish requires --knowledge, --review and --output.');
            const knowledge = JSON.parse(fs.readFileSync(options['--knowledge'], 'utf8'));
            const review = JSON.parse(fs.readFileSync(options['--review'], 'utf8'));
            return publish(dir, id, knowledge, options['--output'], review);
        }
        case 'publish-skill': {
            if (!options['--input'] || !options['--identifiers'] || !options['--output']) throw new Error('publish-skill requires --input, --identifiers and --output.');
            const text = fs.readFileSync(options['--input'], 'utf8');
            const identifiers = JSON.parse(fs.readFileSync(options['--identifiers'], 'utf8'));
            return publishSkill(dir, id, text, options['--output'], identifiers);
        }
    }
}

if (require.main === module) {
    try { console.log(JSON.stringify(cli(process.argv.slice(2)), null, 2)); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { startSession, startAttempt, addNote, evaluate, inspect, publish, publishSkill, defaultDir };
