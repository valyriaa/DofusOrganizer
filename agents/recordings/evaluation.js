'use strict';

const Ajv = require('ajv');
const v1 = require('../skills/organizer-dofus/schemas/recording-v1.schema.json');
const v2 = require('../skills/organizer-dofus/schemas/recording-v2.schema.json');

const ajv = new Ajv({ allErrors: true, allowUnionTypes: true });
ajv.addSchema(v1);
ajv.addSchema(v2);
const validateEvent = ajv.getSchema(`${v2.$id}#/definitions/event`);

function replayTimeline(events, requirePublished = false) {
    if (!Array.isArray(events) || !events.length) throw new Error('Evaluation timeline is empty.');
    const state = { sessionId: null, task: null, currentAttempt: null, attempts: [], approved: false, published: false };
    const attemptIds = new Set();
    for (const [index, event] of events.entries()) {
        if (!validateEvent(event)) throw new Error(`Invalid timeline event ${index}: ${ajv.errorsText(validateEvent.errors)}`);
        if (event.type === 'session_started') {
            if (index !== 0) throw new Error('Session must begin once at the start of the timeline.');
            state.sessionId = event.session_id;
            state.task = event.task;
            continue;
        }
        if (!state.sessionId) throw new Error('Session has not started.');
        if (state.published) throw new Error('Published sessions cannot be modified.');
        if (event.type === 'attempt_started') {
            if (state.approved) throw new Error('Cannot start another attempt after success.');
            if (state.currentAttempt) throw new Error('The current attempt still needs user evaluation.');
            if (attemptIds.has(event.attempt_id)) throw new Error('Attempt ID has already been used.');
            attemptIds.add(event.attempt_id);
            state.currentAttempt = event.attempt_id;
            state.attempts.push({ id: event.attempt_id, verdict: null, feedback: null });
        } else if (event.type === 'note') {
            if (event.attempt_id !== state.currentAttempt) throw new Error('Note does not belong to the active attempt.');
        } else if (event.type === 'evaluation') {
            if (!state.currentAttempt || event.attempt_id !== state.currentAttempt) throw new Error('No matching attempt is awaiting evaluation.');
            const attempt = state.attempts[state.attempts.length - 1];
            attempt.verdict = event.verdict;
            attempt.feedback = event.feedback;
            state.currentAttempt = null;
            if (event.verdict === 'success') state.approved = true;
        } else if (event.type === 'session_published') {
            if (!state.approved || state.currentAttempt) throw new Error('User success evaluation is required before publishing.');
            state.published = true;
        }
    }
    if (requirePublished && !state.published) throw new Error('A successful, published evaluation is required.');
    return state;
}

function replayPortableTimeline(events, requirePublished = false) {
    if (!Array.isArray(events) || !events.length) throw new Error('Evaluation timeline is empty.');
    let nextAttempt = 1;
    const converted = events.map((event, index) => {
        if (!event || event.sequence !== index + 1) throw new Error('Portable timeline sequence must be contiguous and ordered.');
        const at = index + 1;
        if (event.type === 'session_started') return { type: event.type, at, session_id: 'portable', task: event.task };
        if (event.type === 'attempt_started') {
            if (event.attempt !== nextAttempt++) throw new Error('Portable attempt numbers must be consecutive.');
            return { type: event.type, at, attempt_id: `attempt-${event.attempt}`, request: event.request };
        }
        if (event.type === 'note') return { type: event.type, at, attempt_id: event.attempt === null ? null : `attempt-${event.attempt}`, kind: event.kind, source: event.source, detail: event.detail };
        if (event.type === 'evaluation') return { type: event.type, at, attempt_id: `attempt-${event.attempt}`, verdict: event.verdict, feedback: event.feedback };
        if (event.type === 'session_published') return { type: event.type, at };
        throw new Error(`Unknown portable timeline event '${event.type}'.`);
    });
    return replayTimeline(converted, requirePublished);
}

module.exports = { replayTimeline, replayPortableTimeline };
