'use strict';

const fs = require('node:fs');
const Ajv = require('ajv');
const v1 = require('../skills/organizer-dofus/schemas/recording-v1.schema.json');
const v2 = require('../skills/organizer-dofus/schemas/recording-v2.schema.json');
const v3 = require('../skills/organizer-dofus/schemas/recording-v3.schema.json');
const { replayTimeline, replayPortableTimeline } = require('./evaluation');
const { auditPortable } = require('./portable');

const ajv = new Ajv({ allErrors: true, allowUnionTypes: true });
ajv.addSchema(v1);
const validators = { 1: ajv.getSchema(v1.$id), 2: ajv.compile(v2), 3: ajv.compile(v3) };

function validateRecording(record) {
    const validateSchema = validators[record?.format_version];
    if (!validateSchema || ![1, 2, 3].includes(record.format_version)) {
        return { valid: false, errors: ['Unsupported recording format version.'] };
    }
    if (!validateSchema(record)) {
        return {
            valid: false,
            errors: validateSchema.errors.map(error => `${error.instancePath || '/'}: ${error.message}`)
        };
    }
    const seen = new Set();
    const errors = [];
    for (const section of ['game_knowledge', 'protocol_knowledge']) {
        for (const [index, item] of record[section].entries()) {
            if (seen.has(item.id)) errors.push(`/${section}/${index}/id: duplicate knowledge id '${item.id}'`);
            seen.add(item.id);
        }
    }
    if (record.format_version === 2) {
        try { replayTimeline(record.evaluation.timeline, true); }
        catch (error) { errors.push(`/evaluation/timeline: ${error.message}`); }
    }
    if (record.format_version === 3) {
        try { replayPortableTimeline(record.evaluation.timeline, true); }
        catch (error) { errors.push(`/evaluation/timeline: ${error.message}`); }
        errors.push(...auditPortable({ id: record.id, title: record.title, conditions: record.scope.conditions, game_knowledge: record.game_knowledge, protocol_knowledge: record.protocol_knowledge, evaluation: record.evaluation }));
    }
    return { valid: errors.length === 0, errors };
}

if (require.main === module) {
    if (process.argv.length !== 3) {
        console.error('Usage: node recordings/validate.js <recording.json>');
        process.exitCode = 2;
    } else {
        try {
            const recording = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
            const result = validateRecording(recording);
            if (!result.valid) {
                console.error(result.errors.join('\n'));
                process.exitCode = 1;
            } else {
                console.log(`Valid portable recording: ${recording.id}`);
            }
        } catch (error) {
            console.error(`Cannot read recording: ${error.message}`);
            process.exitCode = 1;
        }
    }
}

module.exports = { validateRecording };
