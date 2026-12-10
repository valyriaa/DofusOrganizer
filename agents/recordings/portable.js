'use strict';

const fs = require('node:fs');

function auditPortable(value, localIdentifiers = []) {
    if (!Array.isArray(localIdentifiers) || localIdentifiers.some(item => typeof item !== 'string' || !item)) {
        throw new Error('local_identifiers must be an array of non-empty strings.');
    }
    const findings = [];
    function visit(item, location) {
        if (typeof item === 'string') {
            if (/type\.ankama\.com\/[a-z0-9_.-]+/i.test(item)) findings.push(`${location}: contains a concrete obfuscated type URL`);
            if (/\b\d{4}-\d{2}-\d{2}\b/.test(item)) findings.push(`${location}: contains a local date or session identifier`);
            if (/(?:[A-Za-z]:\\|\/Users\/|\/home\/)/.test(item)) findings.push(`${location}: contains an absolute local path`);
            if (/Buffer\.from\s*\(\s*['"][A-Za-z0-9+/=]{24,}['"]\s*,\s*['"](?:base64|hex)['"]/i.test(item)) findings.push(`${location}: contains captured replay bytes`);
            for (const token of localIdentifiers) {
                const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const word = /^[A-Za-z0-9_-]+$/.test(token);
                const pattern = word ? new RegExp(`(^|[^A-Za-z0-9_-])${escaped}(?=$|[^A-Za-z0-9_-])`, 'i') : new RegExp(escaped, 'i');
                if (pattern.test(item)) findings.push(`${location}: contains a supplied local identifier`);
            }
        } else if (Array.isArray(item)) {
            item.forEach((child, index) => visit(child, `${location}/${index}`));
        } else if (item && typeof item === 'object') {
            for (const [key, child] of Object.entries(item)) visit(child, `${location}/${key}`);
        }
    }
    visit(value, 'content');
    return [...new Set(findings)];
}

function portableTimeline(timeline, summaries) {
    if (!Array.isArray(summaries) || summaries.length !== timeline.length || summaries.some(item => typeof item !== 'string' || !item.trim())) {
        throw new Error('Provide one non-empty portable summary for every local journal event, in order.');
    }
    const attempts = new Map();
    let nextAttempt = 0;
    const events = timeline.map((event, index) => {
        const sequence = index + 1;
        const summary = summaries[index];
        if (event.type === 'session_started') return { sequence, type: event.type, task: summary };
        if (event.type === 'attempt_started') {
            const attempt = ++nextAttempt;
            attempts.set(event.attempt_id, attempt);
            return { sequence, type: event.type, attempt, request: summary };
        }
        if (event.type === 'note') return { sequence, type: event.type, attempt: event.attempt_id === null ? null : attempts.get(event.attempt_id), kind: event.kind, source: event.source, detail: summary };
        if (event.type === 'evaluation') return { sequence, type: event.type, attempt: attempts.get(event.attempt_id), verdict: event.verdict, feedback: summary };
        throw new Error(`Cannot export journal event '${event.type}'.`);
    });
    events.push({ sequence: events.length + 1, type: 'session_published' });
    return events;
}

if (require.main === module) {
    try {
        if (process.argv.length < 3 || process.argv.length > 4) throw new Error('Usage: node recordings/portable.js <skill.md> [local-identifiers.json]');
        const text = fs.readFileSync(process.argv[2], 'utf8');
        const identifiers = process.argv[3] ? JSON.parse(fs.readFileSync(process.argv[3], 'utf8')) : [];
        const findings = auditPortable(text, identifiers);
        if (findings.length) { console.error(findings.join('\n')); process.exitCode = 1; }
        else console.log('No checked local identifiers found. Manual portability review is still required.');
    } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { auditPortable, portableTimeline };
